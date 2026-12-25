import { AdminPage } from "@/components/admin/AdminPage";
import { Skeleton } from "@/components/ui/skeleton";

// The page waits for the server: the Configuration tab can wait some seconds
// for the roster of Notis.
export default function NotificationsLoading() {
    return (
        <AdminPage>
            <div>
                <Skeleton className="mb-2 h-9 w-56" />
                <Skeleton className="h-5 w-96 max-w-full" />
            </div>
            <Skeleton className="h-9 w-60" />
            <Skeleton className="h-96 w-full" />
        </AdminPage>
    );
}
