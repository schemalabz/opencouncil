/** @jest-environment node */
import { env } from '@/env.mjs';
import { cleanMeetingAssets, retireMeetingAsset } from '../muxCleanup';

const mockSave = jest.fn();
const mockPending = jest.fn();
const mockForget = jest.fn();
const mockLock = jest.fn();
const mockFind = jest.fn();
const mockCurrent = jest.fn();
const mockHighlight = jest.fn();
const mockUpdate = jest.fn();
jest.mock('../db/prisma', () => ({
    __esModule: true, default: {
        $transaction: (fn: (db: unknown) => unknown) => fn(jest.requireMock('../db/prisma').default),
        muxRetirement: {
            upsert: (q: unknown) => mockSave(q),
            findFirst: (q: unknown) => mockPending(q),
            deleteMany: (q: unknown) => mockForget(q),
        },
        $executeRaw: (...args: unknown[]) => mockLock(...args),
        $queryRaw: (...args: unknown[]) => mockCurrent(...args),
        councilMeeting: {
            findMany: (q: unknown) => mockFind(q),
            updateMany: (q: unknown) => mockUpdate(q),
        },
        highlight: { count: (q: unknown) => mockHighlight(q) },
    },
}));
jest.mock('../cache', () => ({ revalidateMeeting: jest.fn() }));
jest.mock('@/env.mjs', () => ({ env: { MUX_TOKEN_ID: 'test', MUX_TOKEN_SECRET: 'test' } }));

const now = new Date('2026-12-01T00:00:00Z');
const cutoff = new Date('2025-12-01T00:00:00Z');
const row = { cityId: 'city', id: 'meeting', muxPlaybackId: 'play' };
const archived = { ...row, dateTime: new Date('2001-01-01') };
const originalFetch = global.fetch;
const request = jest.fn();
const lookup = { id: 'play', object: { type: 'asset', id: 'asset' } };
const asset = { id: 'asset', playback_ids: [{ id: 'play' }, { id: 'alias' }] };

beforeEach(() => {
    jest.resetAllMocks();
    global.fetch = request;
    mockPending.mockResolvedValue(null);
    mockFind.mockResolvedValueOnce([row]).mockResolvedValue([]);
    mockCurrent.mockResolvedValue([archived]);
    mockHighlight.mockResolvedValue(0);
    mockUpdate.mockResolvedValue({ count: 1 });
    request.mockImplementation(async (url, init) => init.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : Response.json({ data: url.endsWith('/play') ? lookup : asset }));
});
afterEach(() => { global.fetch = originalFetch; });

it('uses a strict cutoff, deletes by asset ID and only clears an unchanged reference', async () => {
    await cleanMeetingAssets(now, false);
    expect(mockFind.mock.calls[0][0].where.dateTime).toEqual({ lt: cutoff });
    expect(request).toHaveBeenCalledWith('https://api.mux.com/video/v1/assets/asset',
        expect.objectContaining({ method: 'DELETE' }));
    expect(mockUpdate).toHaveBeenCalledWith({
        where: expect.objectContaining({ OR: [row], dateTime: { lt: cutoff } }),
        data: { muxPlaybackId: null },
    });
});

it.each(['dry run', 'changed reference', 'live stream', 'failure'])('protects %s', async reason => {
    if (reason === 'changed reference') mockCurrent.mockResolvedValue([]);
    if (reason === 'live stream') request.mockResolvedValueOnce(Response.json({
        data: { id: 'play', object: { type: 'live_stream', id: 'live' } },
    }));
    if (reason === 'failure') request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const result = await cleanMeetingAssets(now, reason === 'dry run');
    if (reason === 'failure') expect(result.failed).toBe(1);
    expect(request.mock.calls.some(([, init]) => init.method === 'DELETE')).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
});

it('keeps the reference after a failed deletion and continues with the next meeting', async () => {
    mockFind.mockReset().mockResolvedValueOnce([row, { ...row, id: 'next' }]);
    mockCurrent.mockResolvedValueOnce([archived]).mockResolvedValueOnce([archived])
        .mockResolvedValue([{ ...archived, id: 'next' }]);
    request.mockResolvedValueOnce(Response.json({ data: lookup }))
        .mockResolvedValueOnce(Response.json({ data: asset }))
        .mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect(await cleanMeetingAssets(now, false)).toEqual({ checked: 2, cleared: 1, failed: 1, next: null });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0][0].where.OR[0].id).toBe('next');
});

it('keeps the reference when the playback lookup returns 404', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const result = await cleanMeetingAssets(now, false);
    expect(result.failed).toBe(1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(mockUpdate).not.toHaveBeenCalled();
});

it.each(['highlight', 'recent meeting'])('detaches an old meeting while keeping the asset for a %s', async reason => {
    if (reason === 'highlight') mockHighlight.mockResolvedValue(1);
    else mockCurrent.mockResolvedValue([archived, { ...row, id: 'recent', muxPlaybackId: 'alias', dateTime: cutoff }]);
    const result = await cleanMeetingAssets(now, false);
    expect(result.failed).toBe(0);
    expect(mockHighlight.mock.calls[0][0].where.muxPlaybackId.in).toContain('alias');
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(request.mock.calls.some(([, init]) => init.method === 'DELETE')).toBe(false);
});

it('takes the same asset lock before checking the current reference', async () => {
    await cleanMeetingAssets(now, false);
    expect(mockLock).toHaveBeenCalledWith(expect.anything(), 'mux:asset');
    expect(mockLock.mock.invocationCallOrder[0]).toBeLessThan(mockCurrent.mock.invocationCallOrder[0]);
});

it('returns a cursor instead of scanning a second page in one request', async () => {
    const page = Array.from({ length: 11 }, (_, i) => ({ ...row, id: String(i) }));
    mockFind.mockReset().mockResolvedValueOnce(page);
    const result = await cleanMeetingAssets(now, true);
    expect(result.checked).toBe(10);
    expect(result.next).toEqual({ cityId: 'city', id: '9' });
    expect(mockFind).toHaveBeenCalledTimes(1);
});

it('resumes from a removed row using the compound key', async () => {
    await cleanMeetingAssets(now, true, { cityId: 'city', id: 'last' });
    expect(mockFind.mock.calls[0][0].where.OR).toEqual([
        { cityId: { gt: 'city' } }, { cityId: 'city', id: { gt: 'last' } },
    ]);
});
it('retires old aliases together with a single DELETE', async () => {
    const other = { ...archived, id: 'other', muxPlaybackId: 'alias' };
    mockFind.mockReset().mockResolvedValue([row, other]);
    mockCurrent.mockResolvedValue([archived, other]);
    const result = await cleanMeetingAssets(now, false);
    expect(result.cleared).toBe(2);
    expect(result.failed).toBe(0);
    expect(request.mock.calls.filter(([, init]) => init.method === 'DELETE')).toHaveLength(1);
});

async function interruptedDeletion() {
    mockUpdate.mockRejectedValueOnce(new Error('database write failed'));
    const first = await cleanMeetingAssets(now, false);
    expect(first.failed).toBe(1);
    expect(request.mock.calls[2][1].method).toBe('DELETE');
    expect(mockSave.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[2]);
    expect(mockForget).not.toHaveBeenCalled();
    const saved = mockSave.mock.calls[0][0].create;
    expect(saved.assetId).toBe('asset');
    expect(saved.playbackIds).toEqual(['play', 'alias']);
    mockPending.mockImplementation(({ where }) => where.tokenHash === saved.tokenHash &&
        saved.playbackIds.includes(where.playbackIds.has) ? saved : null);
    mockFind.mockResolvedValueOnce([row]);
    request.mockResolvedValue(new Response(null, { status: 404 }));
    mockUpdate.mockClear();
}

it('recovers after Mux succeeds and the DB write fails, without a second DELETE', async () => {
    await interruptedDeletion();
    const retry = await cleanMeetingAssets(now, false);
    expect(retry).toMatchObject({ cleared: 1, failed: 0 });
    expect(request.mock.calls[4][0]).toBe('https://api.mux.com/video/v1/assets/asset');
    expect(request.mock.calls.filter(([, init]) => init.method === 'DELETE')).toHaveLength(1);
    expect(mockForget).toHaveBeenCalledTimes(1);
});

it('lets the transcription callback reconcile a previously deleted asset', async () => {
    await interruptedDeletion();
    expect(await retireMeetingAsset(row, cutoff, false)).toEqual([archived]);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
});

it('does not clear a pending reference under a different Mux token', async () => {
    await interruptedDeletion();
    const original = env.MUX_TOKEN_ID;
    try {
        Object.assign(env, { MUX_TOKEN_ID: 'other' });
        expect((await cleanMeetingAssets(now, false)).failed).toBe(1);
        expect(request).toHaveBeenCalledTimes(4);
    } finally {
        Object.assign(env, { MUX_TOKEN_ID: original });
    }
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockForget).not.toHaveBeenCalled();
});

it.each([200, 401, 503])('retains a pending reference when the asset check returns %i', async status => {
    await interruptedDeletion();
    request.mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(Response.json({ data: asset }, { status }));
    expect((await cleanMeetingAssets(now, false)).failed).toBe(1);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockForget).not.toHaveBeenCalled();
});

it('never deletes when recording the recovery information fails', async () => {
    mockSave.mockRejectedValueOnce(new Error('write failed'));
    expect((await cleanMeetingAssets(now, false)).failed).toBe(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(mockUpdate).not.toHaveBeenCalled();
});

it('makes no writes during a recovery dry run', async () => {
    await interruptedDeletion();
    mockSave.mockClear();
    expect((await cleanMeetingAssets(now, true)).cleared).toBe(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockForget).not.toHaveBeenCalled();
});

it('rechecks highlight ownership after committing the mapping and before deleting', async () => {
    mockHighlight.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const result = await cleanMeetingAssets(now, false);
    expect(result.cleared).toBe(1);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(mockForget).toHaveBeenCalledTimes(1);
});

it('leaves replacements untouched when the meeting changes between transactions', async () => {
    mockCurrent.mockResolvedValueOnce([archived]).mockResolvedValueOnce([]);
    await cleanMeetingAssets(now, false);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(mockUpdate).not.toHaveBeenCalled();
});

it('recovers all archived aliases together and only once', async () => {
    await interruptedDeletion();
    const other = { ...archived, id: 'other', muxPlaybackId: 'alias' };
    mockCurrent.mockResolvedValue([archived, other]);
    const result = await cleanMeetingAssets(now, false);
    expect(result.cleared).toBe(2);
    expect(mockUpdate.mock.calls[0][0].where.OR).toEqual([row, { ...row, id: 'other', muxPlaybackId: 'alias' }]);
    expect(mockForget).toHaveBeenCalledWith({ where: {
        assetId: 'asset', tokenHash: mockSave.mock.calls[0][0].create.tokenHash,
    } });
});
