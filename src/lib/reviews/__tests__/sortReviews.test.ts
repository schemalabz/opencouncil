import type { ReviewListItem } from '@/lib/db/reviews';
import { DEADLINE_WARNING_MS, REVIEW_DEADLINE_MS, deadlineState, parseReviewSort, sortReviews, withElapsed } from '../sortReviews';

const HOUR_MS = 60 * 60 * 1000;

describe('withElapsed', () => {
    it('moves a transcript that still waits across its deadline', () => {
        const waiting = { reviewedAt: null, reviewWaitMs: 35 * HOUR_MS, deadlineLeftMs: HOUR_MS };
        expect(deadlineState(waiting)).toBe('dueSoon');

        const later = withElapsed(waiting, 2 * HOUR_MS);

        expect(later).toEqual({ reviewedAt: null, reviewWaitMs: 37 * HOUR_MS, deadlineLeftMs: -HOUR_MS });
        expect(deadlineState(later)).toBe('overdue');
    });

    it('moves a transcript into the warning window', () => {
        const waiting = { reviewedAt: null, reviewWaitMs: 35 * HOUR_MS, deadlineLeftMs: 13 * HOUR_MS };
        expect(deadlineState(waiting)).toBeNull();
        expect(deadlineState(withElapsed(waiting, 2 * HOUR_MS))).toBe('dueSoon');
    });

    it('keeps a completed review fixed', () => {
        const reviewed = { reviewedAt: new Date(), reviewWaitMs: 30 * HOUR_MS, deadlineLeftMs: 6 * HOUR_MS };
        expect(withElapsed(reviewed, 10 * HOUR_MS)).toBe(reviewed);
    });

    it('keeps a meeting with no transcription fixed', () => {
        const none = { reviewedAt: null, reviewWaitMs: null, deadlineLeftMs: null };
        expect(withElapsed(none, HOUR_MS)).toBe(none);
    });
});

describe('deadlineState', () => {
    const waiting = (deadlineLeftMs: number | null) => ({ reviewedAt: null, deadlineLeftMs });

    it('is overdue only after the deadline', () => {
        expect(deadlineState(waiting(-1))).toBe('overdue');
        expect(deadlineState(waiting(0))).toBe('dueSoon');
    });

    it('is dueSoon only inside the warning window', () => {
        expect(deadlineState(waiting(DEADLINE_WARNING_MS - 1))).toBe('dueSoon');
        expect(deadlineState(waiting(DEADLINE_WARNING_MS))).toBeNull();
    });

    it('gives no state to a completed review or to a meeting with no transcription', () => {
        expect(deadlineState({ reviewedAt: new Date(), deadlineLeftMs: -HOUR_MS })).toBeNull();
        expect(deadlineState(waiting(null))).toBeNull();
    });
});

describe('parseReviewSort', () => {
    it('keeps a known sort and gives the default for the rest', () => {
        expect(parseReviewSort('longestWait')).toBe('longestWait');
        expect(parseReviewSort('date')).toBe('date');
        expect(parseReviewSort('other')).toBe('date');
        expect(parseReviewSort(undefined)).toBe('date');
    });
});

describe('sortReviews', () => {
    const review = (meetingId: string, reviewWaitMs: number | null, reviewed = false) => ({
        meetingId,
        reviewWaitMs,
        deadlineLeftMs: reviewWaitMs === null ? null : REVIEW_DEADLINE_MS - reviewWaitMs,
        reviewedAt: reviewed ? new Date() : null,
    }) as ReviewListItem;
    // The order of the query: the meeting date, newest first.
    const reviews = [
        review('reviewed-1', 5 * HOUR_MS, true),
        review('wait-30h', 30 * HOUR_MS),
        review('not-transcribed', null),
        review('wait-40h', 40 * HOUR_MS),
        review('reviewed-2', 60 * HOUR_MS, true),
        review('overdue', 50 * HOUR_MS),
    ];
    const ids = (sorted: ReviewListItem[]) => sorted.map((r) => r.meetingId);

    it('keeps the order of the query for the default sort', () => {
        expect(sortReviews(reviews, 'date')).toBe(reviews);
    });

    it('sorts longest wait first inside each group', () => {
        expect(ids(sortReviews(reviews, 'longestWait'))).toEqual(
            ['overdue', 'wait-40h', 'wait-30h', 'not-transcribed', 'reviewed-2', 'reviewed-1']);
    });

    it('puts the transcripts that wait in the order of their deadlines', () => {
        const waiting = sortReviews(reviews, 'longestWait').filter((r) => r.deadlineLeftMs !== null && !r.reviewedAt);
        const left = waiting.map((r) => r.deadlineLeftMs);
        expect(left).toEqual([-2 * HOUR_MS, 8 * HOUR_MS, 18 * HOUR_MS]);
    });

    it('does not change the given list', () => {
        const before = ids(reviews);
        sortReviews(reviews, 'longestWait');
        expect(ids(reviews)).toEqual(before);
    });
});
