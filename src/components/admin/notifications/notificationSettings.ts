import type { NotificationBehavior } from '@prisma/client';

/**
 * The three notification settings of a body as the Configuration tab of
 * /admin/notifications names and explains them (#1032). Email is the app's
 * (src/lib/notifications). WhatsApp is Notis's, which reads the setting
 * through the view `notis_meeting_events`: it leaves out a Disabled body and
 * knows no approval step.
 */
const SETTINGS: Record<NotificationBehavior, { label: string; email: string; whatsapp: string }> = {
    NOTIFICATIONS_AUTO: { label: 'Automatic', email: 'Goes out', whatsapp: 'Goes out' },
    NOTIFICATIONS_APPROVAL: {
        label: 'With Approval',
        email: 'Waits for the approval of an admin',
        whatsapp: 'Goes out without approval',
    },
    NOTIFICATIONS_DISABLED: { label: 'Disabled', email: 'Does not go out', whatsapp: 'Does not go out' },
};

/** The settings in the order that the tab explains them. */
export const NOTIFICATION_SETTINGS = (['NOTIFICATIONS_AUTO', 'NOTIFICATIONS_APPROVAL', 'NOTIFICATIONS_DISABLED'] as const)
    .map(value => ({ value, ...SETTINGS[value] }));

export function notificationSettingLabel(setting: NotificationBehavior): string {
    return SETTINGS[setting].label;
}

/**
 * What Notis does when a body leaves Disabled. While the body is Disabled,
 * Notis does not see the news of its meetings, so it does not record that
 * news as sent. When the body leaves Disabled, Notis sees the news of the
 * last days as new. The app creates an email only when a task ends or a
 * person releases a meeting, so it sends nothing for that news by itself.
 */
export const LEAVES_DISABLED_NOTE =
    'Notis can then send the recent news of the meetings of such a body on WhatsApp: the news that it did not send while the body was Disabled. Email does not send that news by itself.';

/**
 * The answer of a write of the setting. `gone` is true when a body of the
 * request no longer exists: the list that the person sees is then out of date.
 */
export type SettingWrite =
    | { ok: true; updated: number }
    | { ok: false; gone: boolean; message: string };

const WRITE_FAILED = 'The notification setting did not change. Try again.';
const BODY_GONE = 'A body of this change no longer exists, so no setting changed. The list now shows the bodies that exist.';

/** Ask the server to set the notification setting of bodies. The server changes every body or none. */
export async function changeNotificationSetting(bodyIds: string[], notificationBehavior: NotificationBehavior): Promise<SettingWrite> {
    try {
        const response = await fetch('/api/admin/notifications/configuration', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bodyIds, notificationBehavior }),
        });
        if (!response.ok) {
            const gone = response.status === 404;
            return { ok: false, gone, message: gone ? BODY_GONE : WRITE_FAILED };
        }
        const result: { updated: number } = await response.json();
        return { ok: true, updated: result.updated };
    } catch (error) {
        console.error('Error changing the notification setting:', error);
        return { ok: false, gone: false, message: WRITE_FAILED };
    }
}
