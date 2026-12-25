import { Link } from "@/i18n/routing";
import { cn } from "@/lib/utils";

export type NotificationTab = "deliveries" | "configuration";

const TABS: ReadonlyArray<{ value: NotificationTab; label: string; href: string }> = [
    { value: "deliveries", label: "Deliveries", href: "/admin/notifications" },
    { value: "configuration", label: "Configuration", href: "/admin/notifications?tab=configuration" },
];

/** The tab of /admin/notifications that the `tab` query parameter names. */
export function notificationTabOf(tab: string | undefined): NotificationTab {
    return tab === "configuration" ? "configuration" : "deliveries";
}

/**
 * The two tabs of /admin/notifications. They are links, so the open tab is in
 * the URL and a reload keeps it.
 */
export function NotificationTabs({ current }: { current: NotificationTab }) {
    return (
        <nav aria-label="Notification pages" className="flex h-9 w-fit items-center gap-0.5 rounded-md bg-muted p-1">
            {TABS.map(tab => (
                <Link
                    key={tab.value}
                    href={tab.href}
                    aria-current={tab.value === current ? "page" : undefined}
                    className={cn(
                        "flex h-7 items-center rounded-[6px] px-3.5 text-sm transition-colors",
                        tab.value === current ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    {tab.label}
                </Link>
            ))}
        </nav>
    );
}
