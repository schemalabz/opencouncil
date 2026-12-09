import type { ReviewListItem } from '@/lib/db/reviews';

export type ReviewSort = 'date' | 'longestWait';

/** The sort of the `sort` URL parameter. An unknown value gives the default order. */
export function parseReviewSort(value: string | undefined): ReviewSort {
    return value === 'longestWait' ? value : 'date';
}

/** The team reviews a transcript within this time after its transcription. */
export const REVIEW_DEADLINE_MS = 48 * 60 * 60 * 1000;

/** A transcript that still waits is due within this time: the dashboard marks it. */
export const DEADLINE_WARNING_MS = 12 * 60 * 60 * 1000;

/**
 * The deadline state of a transcript that still waits: overdue after the
 * deadline, dueSoon inside DEADLINE_WARNING_MS of it. A completed review has
 * none.
 */
export function deadlineState(
    review: Pick<ReviewListItem, 'reviewedAt' | 'deadlineLeftMs'>
): 'overdue' | 'dueSoon' | null {
    if (review.reviewedAt !== null || review.deadlineLeftMs === null) return null;
    if (review.deadlineLeftMs < 0) return 'overdue';
    if (review.deadlineLeftMs < DEADLINE_WARNING_MS) return 'dueSoon';
    return null;
}

/**
 * The review as it is `elapsedMs` after the server read it. The wait of a
 * transcript that still waits goes on, so its time left decreases. A completed
 * review does not change.
 */
export function withElapsed<T extends Pick<ReviewListItem, 'reviewedAt' | 'reviewWaitMs' | 'deadlineLeftMs'>>(
    review: T,
    elapsedMs: number
): T {
    if (elapsedMs === 0 || review.reviewedAt !== null || review.reviewWaitMs === null) return review;
    return {
        ...review,
        reviewWaitMs: review.reviewWaitMs + elapsedMs,
        deadlineLeftMs: review.deadlineLeftMs === null ? null : review.deadlineLeftMs - elapsedMs,
    };
}

/**
 * Longest wait first puts the transcripts that still wait above the ones whose
 * wait a review stopped, and orders each group by wait. Every transcript has
 * the same deadline after its transcription, so this is also the order of the
 * deadlines. The default order is the meeting date, newest first, from the query.
 */
export function sortReviews(reviews: ReviewListItem[], sort: ReviewSort): ReviewListItem[] {
    if (sort === 'date') return reviews;
    return [...reviews].sort((a, b) => {
        const aDone = a.reviewedAt !== null;
        const bDone = b.reviewedAt !== null;
        if (aDone !== bDone) return aDone ? 1 : -1;
        return (b.reviewWaitMs ?? 0) - (a.reviewWaitMs ?? 0);
    });
}
