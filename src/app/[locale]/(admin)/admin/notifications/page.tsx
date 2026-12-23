import { NotificationDeliveries } from '@/components/admin/notifications/NotificationDeliveries';
import { getAdminRealms } from '@/lib/auth';

export default async function AdminNotificationsPage() {
    // The guard of the layout does not run again on a soft navigation.
    await getAdminRealms();

    return <NotificationDeliveries />;
}
