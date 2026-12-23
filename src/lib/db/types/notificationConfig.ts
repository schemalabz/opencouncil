import type { Prisma } from '@prisma/client';

/**
 * A city as the Configuration tab of /admin/notifications reads it (#1032):
 * its status, its sign-up switch, the notification setting of each of its
 * bodies, and the number of its readers who have the email summary on.
 */
export const notificationConfigCitySelect = {
    id: true,
    name: true,
    status: true,
    supportsNotifications: true,
    administrativeBodies: {
        select: { id: true, name: true, tier: true, notificationBehavior: true },
        orderBy: [{ tier: 'asc' }, { name: 'asc' }],
    },
    _count: { select: { notificationPreferences: { where: { notifyByEmail: true } } } },
} satisfies Prisma.CitySelect;

export type NotificationConfigCity = Prisma.CityGetPayload<{ select: typeof notificationConfigCitySelect }>;
export type NotificationConfigBody = NotificationConfigCity['administrativeBodies'][number];

export interface NotificationConfig {
    cities: NotificationConfigCity[];
    /**
     * The phone subscribers of each city, as Notis has them. A city that is
     * not a key has none. Null when Notis did not answer.
     */
    phoneSubscribersByCity: Record<string, number> | null;
}
