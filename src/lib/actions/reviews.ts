"use server";

import { after } from "next/server";
import { getCurrentUser, withUserAuthorizedToEdit } from "@/lib/auth";
import {
    setMeetingReviewer as storeMeetingReviewer,
    type ReviewerUser,
} from "@/lib/db/meetingReviewers";
import {
    getMeetingReviewStats as readMeetingReviewStats,
    getReviewProgressForMeeting as readReviewProgress,
} from "@/lib/db/reviews";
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
    const reviewer = await storeMeetingReviewer({ cityId, meetingId }, userId);

    const assigner = await getCurrentUser();
    if (reviewer && reviewer.id !== assigner?.id) {
        // After the response, so the dropdown does not wait for the email.
        after(() => sendReviewAssignedEmail({ cityId, meetingId, reviewer }));
    }
    return reviewer;
}

/** The review detail of one meeting. The read checks the viewer's right on the city. */
export async function getReviewProgressForMeeting(meeting: { cityId: string; meetingId: string }) {
    return readReviewProgress(meeting);
}

/** The review stats that the completion dialog shows. The read checks the viewer's right on the city. */
export async function getMeetingReviewStats(meeting: { cityId: string; meetingId: string }) {
    return readMeetingReviewStats(meeting);
}
