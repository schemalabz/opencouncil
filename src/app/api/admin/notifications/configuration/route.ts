import { NextRequest, NextResponse } from 'next/server';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { handleApiError } from '@/lib/api/errors';
import { setNotificationBehavior } from '@/lib/db/administrativeBodies';
import { setNotificationBehaviorRequestSchema } from '@/lib/zod-schemas/administrativeBody';

/**
 * Set the notification setting of one body or of many, from the
 * Configuration tab of /admin/notifications (#1032). For a superadmin only.
 */
export async function PATCH(request: NextRequest) {
    try {
        // The right comes first, so a person without it learns nothing from the parse.
        await withUserAuthorizedToEdit({});
        const { bodyIds, notificationBehavior } = setNotificationBehaviorRequestSchema.parse(await request.json().catch(() => null));

        return NextResponse.json(await setNotificationBehavior(bodyIds, notificationBehavior));
    } catch (error) {
        return handleApiError(error, 'Failed to set the notification setting');
    }
}
