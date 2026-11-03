import { NextRequest, NextResponse } from 'next/server';
import { withRight } from '@/lib/auth';
import { getCityRealm } from '@/lib/db/cityRealm';
import { handleApiError } from '@/lib/api/errors';
import { createNotificationsForMeeting, requireManualNotificationsAllowed } from '@/lib/db/notifications';
import { releaseNotifications } from '@/lib/notifications/deliver';
import { sendNotificationsCreatedAdminAlert, sendNotificationsSentAdminAlert } from '@/lib/discord';
import prisma from '@/lib/db/prisma';
import { meetingLabelInCity } from '@/lib/meetingName';
import { meetingNameSelect } from '@/lib/db/types';
import { createMeetingNotificationsRequestSchema } from '@/lib/zod-schemas/notification';

export async function POST(
    request: NextRequest,
    props: { params: Promise<{ cityId: string; meetingId: string }> }
) {
    const params = await props.params;
    try {
        // The guard comes before the parse, so a caller without the right
        // learns nothing of the schema.
        await withRight('notification.send', { cityId: params.cityId, councilMeetingId: params.meetingId });

        const { type, subjectImportances, sendImmediately } = createMeetingNotificationsRequestSchema.parse(await request.json());

        // A send without the approval queue skips the review of the realm's
        // admins, so it is theirs. A missing realm names no scope that passes.
        if (sendImmediately) {
            const realm = await getCityRealm(params.cityId);
            await withRight('admin', realm ? { realm } : {});
        }

        // A body with its notifications off sends none, whoever asks.
        await requireManualNotificationsAllowed(params.cityId, params.meetingId);

        console.log(`Creating ${type} notifications for meeting ${params.meetingId} with ${Object.keys(subjectImportances).length} subject overrides`);

        // Create notifications
        const stats = await createNotificationsForMeeting(
            params.cityId,
            params.meetingId,
            type,
            subjectImportances
        );

        console.log(`Created ${stats.notificationsCreated} notifications for ${stats.subjectsTotal} subjects`);

        // Get meeting details for Discord alert
        const meeting = await prisma.councilMeeting.findUnique({
            where: { cityId_id: { cityId: params.cityId, id: params.meetingId } },
            include: {
                city: true,
                administrativeBody: meetingNameSelect.administrativeBody,
            }
        });

        // Send Discord admin alert about notification creation
        if (stats.notificationsCreated > 0 && meeting) {
            sendNotificationsCreatedAdminAlert({
                cityName: meeting.city.name_en,
                meetingName: meetingLabelInCity(meeting, 'el'),
                notificationType: type,
                notificationsCreated: stats.notificationsCreated,
                subjectsTotal: stats.subjectsTotal,
                cityId: params.cityId,
                meetingId: params.meetingId,
                autoSend: sendImmediately
            });
        }

        // If sendImmediately is true, release the notifications
        let releaseResult = null;
        if (sendImmediately && stats.notificationIds.length > 0) {
            console.log('Sending notifications immediately...');
            releaseResult = await releaseNotifications(stats.notificationIds);
            console.log(`Released notifications: ${releaseResult.emailsSent} emails`);

            // Send Discord admin alert about sending
            sendNotificationsSentAdminAlert({
                cityId: params.cityId,
                meetingId: params.meetingId,
                cityName: meeting?.city.name_en ?? params.cityId,
                meetingName: meeting ? meetingLabelInCity(meeting, 'el') : params.meetingId,
                notificationCount: stats.notificationsCreated,
                emailsSent: releaseResult.emailsSent,
                failed: releaseResult.failed,
                leftPending: releaseResult.leftPending
            });
        }

        return NextResponse.json({
            success: true,
            notificationsCreated: stats.notificationsCreated,
            subjectsTotal: stats.subjectsTotal,
            sent: sendImmediately,
            releaseResult: releaseResult || undefined
        });
    } catch (error) {
        return handleApiError(error, 'Failed to create notifications');
    }
}

