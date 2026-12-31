import type { ReviewListItem } from '@/lib/db/reviews';
import { summarizeReviews } from '../reviewStatus';

const HOUR = 60 * 60 * 1000;
const ZONE = 'Europe/Athens';
/** 08:30 in Athens. */
const NOW = new Date('2026-12-31T06:30:00Z');

const maria = { id: 'maria', name: 'Maria', email: 'maria@example.com' };
const editsBy = (userId: string, userName: string | null) => ({ userId, userName, userEmail: `${userId}@example.com`, editCount: 3 });

function review(over: Partial<ReviewListItem>): ReviewListItem {
    return {
        status: 'needsReview',
        meetingDurationMs: 2 * HOUR,
        leftToReviewMs: 2 * HOUR,
        assignedReviewer: null,
        primaryReviewer: null,
        transcribedAt: null,
        reviewedAt: null,
        deadlineLeftMs: 40 * HOUR,
        ...over,
    } as ReviewListItem;
}

describe('summarizeReviews', () => {
    it('gives each person their time left, the most work first, and the rest to nobody', () => {
        const status = summarizeReviews([
            review({ assignedReviewer: maria, leftToReviewMs: HOUR }),
            // Assigned to Maria, so it is hers although Nikos made the edits.
            review({ assignedReviewer: maria, primaryReviewer: editsBy('nikos', 'Nikos'), deadlineLeftMs: -HOUR }),
            // Nobody assigned: it belongs to the person who started it.
            review({ primaryReviewer: editsBy('nikos', null), leftToReviewMs: 4 * HOUR }),
            review({ leftToReviewMs: 5 * HOUR }),
        ], NOW, ZONE);

        expect(status).toMatchObject({
            transcripts: 4,
            leftMs: 12 * HOUR,
            overdue: 1,
            reviewers: [
                { name: 'nikos@example.com', transcripts: 1, leftMs: 4 * HOUR },
                { name: 'Maria', transcripts: 2, leftMs: 3 * HOUR },
            ],
            unassigned: { transcripts: 1, leftMs: 5 * HOUR },
        });
    });

    it('counts as due today only a deadline before midnight in the zone, and not one that passed', () => {
        const untilMidnight = 15.5 * HOUR;
        const status = summarizeReviews(
            [-1, 0, untilMidnight - 1, untilMidnight].map(deadlineLeftMs => review({ deadlineLeftMs })), NOW, ZONE);
        expect(status).toMatchObject({ overdue: 1, dueToday: 2 });
    });

    it('counts yesterday by the calendar day of the zone, with the full recordings', () => {
        const done = { status: 'completed' as const, leftToReviewMs: 0 };
        const status = summarizeReviews([
            // 00:00 and 23:59 of 30 December in Athens
            review({ transcribedAt: new Date('2026-12-29T22:00:00Z'), leftToReviewMs: HOUR }),
            review({ ...done, transcribedAt: new Date('2026-12-28T10:00:00Z'), reviewedAt: new Date('2026-12-30T21:59:00Z'), meetingDurationMs: 3 * HOUR }),
            // 23:59 of 29 December, and 00:00 of 31 December
            review({ transcribedAt: new Date('2026-12-29T21:59:00Z') }),
            review({ ...done, transcribedAt: new Date('2026-12-28T10:00:00Z'), reviewedAt: new Date('2026-12-30T22:00:00Z') }),
        ], NOW, ZONE);
        expect(status.yesterday).toEqual({ newMs: 2 * HOUR, reviewedMs: 3 * HOUR });
        expect(status.transcripts).toBe(2);
    });
});
