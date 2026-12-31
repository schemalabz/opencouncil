/** @jest-environment node */
import type { ReviewListItem } from '@/lib/db/reviews';

const mockQueue = jest.fn();
jest.mock('@/lib/db/reviews', () => ({ getReviewQueue: (...args: unknown[]) => mockQueue(...args) }));
const mockSend = jest.fn();
jest.mock('@/lib/discord', () => ({ sendReviewStatusAlert: (...args: unknown[]) => mockSend(...args) }));

import { sendDailyReviewStatus } from '../dailyStatus';

const HOUR = 60 * 60 * 1000;

// The answer goes to the log of the cron, so toEqual holds it to the counts.
it('reads what the Reviews page shows a superadmin, and answers with counts only', async () => {
    mockQueue.mockResolvedValue([{
        status: 'inProgress',
        reviewedAt: null,
        transcribedAt: null,
        deadlineLeftMs: -HOUR,
        meetingDurationMs: 2 * HOUR,
        leftToReviewMs: HOUR,
        primaryReviewer: null,
        assignedReviewer: { id: 'maria', name: 'Maria', email: 'maria@example.com' },
    } satisfies Partial<ReviewListItem>]);

    const answer = await sendDailyReviewStatus();

    expect(mockQueue).toHaveBeenCalledWith({ show: 'all', last30Days: true }, null);
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({
        reviewers: [{ name: 'Maria', transcripts: 1, leftMs: HOUR }],
    }));
    expect(answer).toEqual({ transcripts: 1, overdue: 1, dueToday: 0 });
});
