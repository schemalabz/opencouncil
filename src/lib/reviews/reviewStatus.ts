import type { ReviewListItem } from '@/lib/db/reviews';
import { dayBefore, dayBounds } from '@/lib/dates/dayBounds';
import { localCalendarDate } from '@/lib/formatters/time';
import { deadlineState } from '@/lib/reviews/sortReviews';

/**
 * The person whom the dashboard shows as the reviewer: the assigned one, else
 * the one with the most edits. Null when nobody is assigned and nobody started.
 */
export function shownReviewer(
    { assignedReviewer, primaryReviewer }: Pick<ReviewListItem, 'assignedReviewer' | 'primaryReviewer'>
): { id: string; name: string } | null {
    if (assignedReviewer) return { id: assignedReviewer.id, name: assignedReviewer.name || assignedReviewer.email };
    if (primaryReviewer) return { id: primaryReviewer.userId, name: primaryReviewer.userName || primaryReviewer.userEmail };
    return null;
}

/** The recording time that waits for a review. A completed review has none left. */
export function totalLeftToReviewMs(reviews: Pick<ReviewListItem, 'leftToReviewMs'>[]): number {
    return reviews.reduce((sum, review) => sum + review.leftToReviewMs, 0);
}

export interface ReviewLoad {
    transcripts: number;
    leftMs: number;
}

export interface ReviewStatusSummary extends ReviewLoad {
    /** Past the deadline. A count of the team, not of a person. */
    overdue: number;
    /** Not overdue yet, with a deadline before the end of the day. */
    dueToday: number;
    /** The people who have a transcript, the most work first. */
    reviewers: Array<ReviewLoad & { name: string }>;
    /** Nobody is assigned, and nobody started. */
    unassigned: ReviewLoad;
    /** Full recording time, by the calendar day before `now`. */
    yesterday: { newMs: number; reviewedMs: number };
}

function loadOf(reviews: ReviewListItem[]): ReviewLoad {
    return {
        transcripts: reviews.length,
        leftMs: totalLeftToReviewMs(reviews),
    };
}

/** Where the team is with the reviews. `reviews` holds the completed ones too: they give yesterday. */
export function summarizeReviews(reviews: ReviewListItem[], now: Date, timeZone: string): ReviewStatusSummary {
    const waiting = reviews.filter(review => review.status !== 'completed');

    const byReviewer = new Map<string, { name: string; reviews: ReviewListItem[] }>();
    const unassigned: ReviewListItem[] = [];
    for (const review of waiting) {
        const reviewer = shownReviewer(review);
        if (!reviewer) {
            unassigned.push(review);
            continue;
        }
        const entry = byReviewer.get(reviewer.id) ?? { name: reviewer.name, reviews: [] };
        entry.reviews.push(review);
        byReviewer.set(reviewer.id, entry);
    }

    const today = localCalendarDate(now, timeZone);
    const leftTodayMs = dayBounds(today, timeZone).end.getTime() - now.getTime();
    const yesterday = dayBounds(dayBefore(today), timeZone);
    const durationOn = (at: (review: ReviewListItem) => Date | null) => reviews
        .filter(review => {
            const date = at(review);
            return date !== null && date >= yesterday.start && date <= yesterday.end;
        })
        .reduce((sum, review) => sum + review.meetingDurationMs, 0);

    return {
        ...loadOf(waiting),
        overdue: waiting.filter(review => deadlineState(review) === 'overdue').length,
        dueToday: waiting.filter(({ deadlineLeftMs }) =>
            deadlineLeftMs !== null && deadlineLeftMs >= 0 && deadlineLeftMs <= leftTodayMs).length,
        reviewers: [...byReviewer.values()]
            .map(({ name, reviews: theirs }) => ({ name, ...loadOf(theirs) }))
            .sort((a, b) => b.leftMs - a.leftMs || a.name.localeCompare(b.name)),
        unassigned: loadOf(unassigned),
        yesterday: {
            newMs: durationOn(review => review.transcribedAt),
            reviewedMs: durationOn(review => review.reviewedAt),
        },
    };
}
