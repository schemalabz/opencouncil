import 'server-only';
import { getReviewQueue } from '@/lib/db/reviews';
import { sendReviewStatusAlert } from '@/lib/discord';
import { DEFAULT_TIMEZONE } from '@/lib/formatters/time';
import { summarizeReviews, type ReviewStatusSummary } from '@/lib/reviews/reviewStatus';

/**
 * The daily cron: send the team the status of the reviews. It reads what the
 * Reviews page shows a superadmin by default: every realm, the last 30 days.
 * The day is the day of the team, not of a city. The result goes to the log of
 * the cron, so it holds counts and no names.
 */
export async function sendDailyReviewStatus(): Promise<Pick<ReviewStatusSummary, 'transcripts' | 'overdue' | 'dueToday'>> {
    const reviews = await getReviewQueue({ show: 'all', last30Days: true }, null);
    const status = summarizeReviews(reviews, new Date(), DEFAULT_TIMEZONE);
    await sendReviewStatusAlert(status);
    return { transcripts: status.transcripts, overdue: status.overdue, dueToday: status.dueToday };
}
