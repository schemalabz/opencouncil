import type { ReviewListItem } from '@/lib/db/reviews';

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
