import "server-only";
import prisma from "./prisma";
import { withUserAuthorizedToEdit } from "@/lib/auth";
import { rosterToSignupRow, summarizeSignups } from "@/lib/admin/signup-series";
import { getNotisRoster } from "@/lib/notis/client";
import { notificationConfigCitySelect, type NotificationConfig } from "./types";

/**
 * What the Configuration tab of /admin/notifications shows (#1032): every
 * city with the notification setting of each of its bodies and its subscriber
 * counts. For a superadmin only, because the counts cover every realm.
 *
 * The phone counts come from the roster of Notis through summarizeSignups,
 * which is the read of /admin/signups, so the two pages give the same number.
 * Notis can be down or not configured. The settings must show then also, so
 * the phone counts are null and the rest of the answer does not change.
 */
export async function getNotificationConfig(): Promise<NotificationConfig> {
    await withUserAuthorizedToEdit({});

    const [cities, notis] = await Promise.all([
        prisma.city.findMany({ select: notificationConfigCitySelect }),
        getNotisRoster(),
    ]);

    return {
        cities,
        phoneSubscribersByCity: notis.ok
            ? summarizeSignups(notis.data.map(rosterToSignupRow), new Date()).subscribersByCity
            : null,
    };
}
