"use server";

import { after } from "next/server";
import { getCurrentUser, withUserAuthorizedToEdit } from "@/lib/auth";
import {
    setMeetingReviewer as storeMeetingReviewer,
    type ReviewerUser,
} from "@/lib/db/meetingReviewers";
import { sendReviewAssignedEmail } from "@/lib/email/reviewAssigned";

/**
 * Browser-facing assignment of a meeting's transcript review.
 * Only a superadmin can call it, and only a superadmin can be the target.
 *
 * The new reviewer gets an email, unless they assigned the review to
 * themselves or already held it.
 */
export async function setMeetingReviewer(
    cityId: string,
    meetingId: string,
    userId: string | null
): Promise<ReviewerUser | null> {
    await withUserAuthorizedToEdit({});
    const { reviewer, previousReviewerId } = await storeMeetingReviewer({ cityId, meetingId }, userId);

    const assigner = await getCurrentUser();
    if (reviewer && reviewer.id !== previousReviewerId && reviewer.id !== assigner?.id) {
        // After the response, so the dropdown does not wait for the email.
        after(() => sendReviewAssignedEmail({
            cityId,
            meetingId,
            reviewer,
            assignedBy: assigner?.name || assigner?.email || null,
        }));
    }
    return reviewer;
}
