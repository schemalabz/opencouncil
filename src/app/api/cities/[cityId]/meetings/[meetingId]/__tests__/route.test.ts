/** @jest-environment node */

/**
 * The single-meeting GET has no auth. The new meeting of a postponement must
 * not name the meeting that it replaced, which readers can no longer see.
 *
 * PUT of a meeting: an absent body leaves the meeting where it is, and a body
 * admin may move a meeting only to a body they administer (#828).
 */
const mockWithRight = jest.fn();
const mockGetCouncilMeetingDirect = jest.fn();
const mockUpdateMeetingWithEffects = jest.fn();

jest.mock('@/lib/auth', () => ({
    withRight: (...args: unknown[]) => mockWithRight(...args),
}));
jest.mock('@/lib/db/meetings', () => ({
    getCouncilMeetingDirect: (...args: unknown[]) => mockGetCouncilMeetingDirect(...args),
}));
jest.mock('@/lib/meetingWrites', () => ({
    updateMeetingWithEffects: (...args: unknown[]) => mockUpdateMeetingWithEffects(...args),
}));
jest.mock('@/lib/getMeetingData', () => ({ getMeetingDataCore: jest.fn() }));

import { GET, PUT } from '../route';
import { getMeetingDataCore } from '@/lib/getMeetingData';
import { ForbiddenError } from '@/lib/api/errors';

const CITY = 'chania';
const MEETING = 'nov5_2026';
const props = { params: Promise.resolve({ cityId: CITY, meetingId: MEETING }) };
const EDIT = { date: '2026-11-05T18:00:00.000Z' };

function request(body: unknown) {
    return { json: async () => body } as never;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockWithRight.mockResolvedValue(true);
    mockGetCouncilMeetingDirect.mockResolvedValue({ administrativeBodyId: 'youth' });
    mockUpdateMeetingWithEffects.mockResolvedValue({ id: MEETING });
});

const mockCore = getMeetingDataCore as jest.MockedFunction<typeof getMeetingDataCore>;

function meetingData(postponedFromId: string | null) {
    return {
        meeting: {
            id: 'mar19_2026',
            cityId: 'chania',
            name: null,
            name_en: null,
            kind: 'ordinary',
            dateTime: new Date('2026-03-19T16:00:00Z'),
            format: 'inPerson',
            closedToPublic: false,
            youtubeUrl: 'https://youtu.be/x',
            videoUrl: 'https://cdn/v.mp4',
            audioUrl: null,
            muxPlaybackId: 'mux1',
            place: null,
            postponedFromId,
            postponedFromDate: new Date('2026-03-12T16:00:00Z'),
            administrativeBody: { name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council', place: null },
        },
        city: { timezone: 'Europe/Athens' },
        transcript: [{ id: 'seg1' }],
        speakerTags: [{ id: 'tag1' }],
        transcriptHiddenForReview: false,
        notificationsDisabled: false,
    } as unknown as Awaited<ReturnType<typeof getMeetingDataCore>>;
}

describe('GET /api/cities/[cityId]/meetings/[meetingId]', () => {
    it.each(['videoUrl', 'audioUrl'] as const)('returns the original %s without Mux', async field => {
        const data = meetingData(null);
        const url = field === 'videoUrl' ? 'https://cdn/v.mp4' : 'https://cdn/a.mp3';
        Object.assign(data.meeting, {
            dateTime: new Date('2000-01-01'), muxPlaybackId: null, videoUrl: null, [field]: url,
        });
        mockCore.mockResolvedValue(data);
        const response = await GET({} as Request, props);
        expect(response.status).toBe(200);
        expect((await response.json()).meeting).toMatchObject({ [field]: url, muxPlaybackId: null });
    });

    it.each([null, 'mar12_2026'])('never returns the id of the postponed meeting (link in the row: %s)', async (postponedFromId) => {
        mockCore.mockResolvedValue(meetingData(postponedFromId));
        const response = await GET({} as Request, { params: Promise.resolve({ cityId: 'chania', meetingId: 'mar19_2026' }) });
        const text = await response.text();
        expect(text).not.toContain('postponedFromId');
        expect(text).not.toContain('mar12_2026');
        expect(JSON.parse(text).meeting).toMatchObject({
            name: 'Δημοτικό Συμβούλιο · Τακτική Συνεδρίαση · 19/03/2026',
            title: 'Τακτική Συνεδρίαση',
            name_en: 'Municipal Council · Regular Meeting · 19/03/2026',
            postponedFromDate: '2026-03-12T16:00:00.000Z',
        });
    });
});

describe('PUT /api/cities/{cityId}/meetings/{meetingId}', () => {
    it('leaves the body as it is when the request omits it', async () => {
        const res = await PUT(request(EDIT), props);

        expect(res.status).toBe(200);
        expect(mockWithRight).toHaveBeenCalledTimes(1);
        expect(mockWithRight).toHaveBeenCalledWith('meeting.manage', { cityId: CITY, councilMeetingId: MEETING });
        expect(mockUpdateMeetingWithEffects.mock.calls[0][2]).not.toHaveProperty('administrativeBodyId');
    });

    it('asks for no more rights when the request repeats the current body', async () => {
        const res = await PUT(request({ ...EDIT, administrativeBodyId: 'youth' }), props);

        expect(res.status).toBe(200);
        expect(mockWithRight).toHaveBeenCalledTimes(1);
        expect(mockUpdateMeetingWithEffects.mock.calls[0][2]).toMatchObject({ administrativeBodyId: 'youth' });
    });

    it('asks for the destination body on a move', async () => {
        await PUT(request({ ...EDIT, administrativeBodyId: 'culture' }), props);

        expect(mockWithRight).toHaveBeenCalledWith('meeting.manage', { cityId: CITY, administrativeBodyId: 'culture' });
        expect(mockUpdateMeetingWithEffects.mock.calls[0][2]).toMatchObject({ administrativeBodyId: 'culture' });
    });

    it('asks for the city to clear the body, with null or an empty string', async () => {
        for (const administrativeBodyId of [null, '']) {
            jest.clearAllMocks();
            mockWithRight.mockResolvedValue(true);
            mockGetCouncilMeetingDirect.mockResolvedValue({ administrativeBodyId: 'youth' });

            await PUT(request({ ...EDIT, administrativeBodyId }), props);

            expect(mockWithRight).toHaveBeenCalledWith('meeting.manage', { cityId: CITY });
            expect(mockUpdateMeetingWithEffects.mock.calls[0][2]).toMatchObject({ administrativeBodyId: null });
        }
    });

    it('returns 404 for a meeting that does not exist, with or without a body', async () => {
        mockGetCouncilMeetingDirect.mockResolvedValue(null);

        for (const body of [EDIT, { ...EDIT, administrativeBodyId: 'youth' }]) {
            const res = await PUT(request(body), props);
            expect(res.status).toBe(404);
        }
        expect(mockUpdateMeetingWithEffects).not.toHaveBeenCalled();
    });

    it('writes nothing when the caller may not take the meeting to the destination', async () => {
        mockWithRight
            .mockResolvedValueOnce(true)
            .mockRejectedValueOnce(new ForbiddenError('Not authorized'));

        const res = await PUT(request({ ...EDIT, administrativeBodyId: 'culture' }), props);

        expect(res.status).toBe(403);
        expect(mockUpdateMeetingWithEffects).not.toHaveBeenCalled();
    });
});
