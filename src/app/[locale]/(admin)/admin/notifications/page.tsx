import { AdminPage, AdminPageHeader } from '@/components/admin/AdminPage';
import { NotificationConfiguration } from '@/components/admin/notifications/NotificationConfiguration';
import { NotificationDeliveries } from '@/components/admin/notifications/NotificationDeliveries';
import { NotificationTabs, notificationTabOf } from '@/components/admin/notifications/NotificationTabs';
import { getAdminRealms } from '@/lib/auth';
import { getNotificationConfig } from '@/lib/db/notificationConfig';

export default async function AdminNotificationsPage({ searchParams }: {
    searchParams: Promise<{ tab?: string }>;
}) {
    // The guard of the layout does not run again on a soft navigation.
    const realms = await getAdminRealms();
    // The Configuration tab covers every realm, so only a superadmin has it.
    // A realm admin gets the deliveries list as before, with no tab bar.
    const superadmin = realms === null;
    const { tab } = await searchParams;

    if (!superadmin || notificationTabOf(tab) === 'deliveries') {
        return <NotificationDeliveries tabs={superadmin ? <NotificationTabs current="deliveries" /> : undefined} />;
    }

    const config = await getNotificationConfig();

    return (
        <AdminPage>
            <AdminPageHeader
                title="Notifications"
                description="The notification setting of each body of each city, and the subscribers that it reaches."
            />
            <NotificationTabs current="configuration" />
            <NotificationConfiguration {...config} />
        </AdminPage>
    );
}
