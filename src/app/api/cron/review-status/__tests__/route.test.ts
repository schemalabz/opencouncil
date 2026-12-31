/** @jest-environment node */
const mockEnv: { CRON_SECRET?: string } = { CRON_SECRET: 'secret' };
jest.mock('@/env.mjs', () => ({ env: mockEnv }));
const mockSend = jest.fn();
jest.mock('@/lib/reviews/dailyStatus', () => ({ sendDailyReviewStatus: () => mockSend() }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/cron/review-status/route';

const get = (authorization?: string) => GET(new NextRequest('http://localhost/api/cron/review-status', {
    headers: authorization ? { authorization } : {},
}));

beforeEach(() => mockSend.mockReset().mockResolvedValue({ transcripts: 2, overdue: 1, dueToday: 0 }));

describe('GET /api/cron/review-status', () => {
    it.each([undefined, 'Bearer wrong'])('answers 401 to %p and sends nothing', async (authorization) => {
        expect((await get(authorization)).status).toBe(401);
        expect(mockSend).not.toHaveBeenCalled();
    });

    it('sends the status with the right secret', async () => {
        const response = await get('Bearer secret');
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ transcripts: 2, overdue: 1, dueToday: 0 });
    });

    it('answers 500 when the run throws, so the cron log shows the failure', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        mockSend.mockRejectedValue(new Error('db down'));
        expect((await get('Bearer secret')).status).toBe(500);
    });
});
