import 'server-only';
import { env } from '@/env.mjs';
import { getMeetingForReviewEmail, type ReviewerUser } from '@/lib/db/meetingReviewers';
import { getLocalizedName } from '@/lib/formatters/name';
import { meetingDatedLabel } from '@/lib/meetingName';
import { realmContentUrl } from '@/lib/utils/realmBaseUrl';
import { sendEmail } from '@/lib/email/resend';
import { renderReactEmailToHtml } from '@/lib/email/render';
import { ReviewAssignedEmail, reviewAssignedSubject } from '@/lib/email/templates/ReviewAssignedEmail';

interface ReviewAssignment {
    cityId: string;
    meetingId: string;
    reviewer: ReviewerUser;
    /** The name, or else the email address, of the superadmin who made the assignment. */
    assignedBy: string | null;
}

/**
 * Tell a superadmin that the review of a meeting is now theirs. The
 * assignment stands without the email, so a failure is logged and never thrown.
 */
export async function sendReviewAssignedEmail({ cityId, meetingId, reviewer, assignedBy }: ReviewAssignment): Promise<void> {
    try {
        const meeting = await getMeetingForReviewEmail({ cityId, meetingId });
        if (!meeting) {
            console.error(`Review assignment email not sent: no meeting ${cityId}/${meetingId}`);
            return;
        }

        const meetingLabel = meetingDatedLabel(meeting, 'el', meeting.city.timezone);
        const cityName = getLocalizedName(meeting.city, 'el');
        const html = await renderReactEmailToHtml(ReviewAssignedEmail({
            reviewerName: reviewer.name || reviewer.email.split('@')[0],
            assignedBy,
            meetingLabel,
            authorityName: meeting.city.name_municipality,
            transcriptUrl: realmContentUrl(meeting.city.realm, `/${cityId}/${meetingId}/transcript`),
            reviewsUrl: `${env.NEXTAUTH_URL}/admin/reviews`,
        }));

        const result = await sendEmail({
            from: 'notifications',
            to: reviewer.email,
            subject: reviewAssignedSubject(meetingLabel, cityName),
            html,
        });
        if (!result.success) {
            console.error(`Review assignment email to user ${reviewer.id} failed (${result.outcome}): ${result.message}`);
        }
    } catch (error) {
        console.error('Error sending review assignment email:', error);
    }
}
