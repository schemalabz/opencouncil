/** @jest-environment node */
import { NextRequest } from 'next/server';
import { POST } from '../route';
import { cleanMeetingAssets } from '@/lib/muxCleanup';

jest.mock('@/env.mjs', () => ({
    env: { CRON_SECRET: 'test', MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 'secret' },
}));
jest.mock('@/lib/muxCleanup', () => ({ cleanMeetingAssets: jest.fn() }));

const endpoint = 'http://localhost/api/cron/cleanup-meeting-assets';
const clean = jest.mocked(cleanMeetingAssets);
beforeEach(() => {
    clean.mockReset().mockResolvedValue({ checked: 0, failed: 0, cleared: 0, next: null });
});

it('refuses anonymous callers even when deletion is requested', async () => {
    const response = await POST(new NextRequest(endpoint + '?dryRun=false', { method: 'POST' }));
    expect(response.status).toBe(401);
    expect(clean).not.toHaveBeenCalled();
});

it.each([['', true], ['?dryRun=typo', true], ['?dryRun=false', false]] as const)(
    'requires explicit opt-in for deletion (%s)', async (query, dryRun) => {
        const response = await POST(new NextRequest(endpoint + query, {
            method: 'POST', headers: { authorization: 'Bearer test' },
        }));
        expect(response.status).toBe(200);
        expect(clean).toHaveBeenCalledWith(expect.any(Date), dryRun, undefined);
    },
);

it('resumes after the last city and meeting without changing the cutoff', async () => {
    const start = '2026-01-01T03:00:00.000Z';
    const response = await POST(new NextRequest(endpoint + '?cityId=c&id=m&start=' + start, {
        method: 'POST', headers: { authorization: 'Bearer test' },
    }));
    expect(response.status).toBe(200);
    expect(clean).toHaveBeenCalledWith(new Date(start), true, { cityId: 'c', id: 'm' });
});

it('rejects a future cutoff even for authenticated requests', async () => {
    const response = await POST(new NextRequest(endpoint + '?start=2099-01-01&dryRun=false', {
        method: 'POST', headers: { authorization: 'Bearer test' },
    }));
    expect(response.status).toBe(400);
    expect(clean).not.toHaveBeenCalled();
});
