import { LayoutDashboard, Users, FileText, Files, FileOutput, UserRound, UserCog, List, RefreshCw, Search, Bell, QrCode, ClipboardCheck, MessageSquareText, Landmark, Tag, Building2, BarChart3, Bot, LayoutTemplate, Mailbox, type LucideIcon } from "lucide-react";

export type AdminMenuItem = { title: string; icon: LucideIcon; url: string };

/** The emails that a deployment holds instead of sending. Production has no such page, so the menu hides it there. */
export const MAILBOX_PAGE = "/admin/mailbox";

// A realm admin (#875) sees the pages whose rows carry a city of their
// realms. The menu hides the others, SUPERADMIN_ADMIN_PAGES.
export const adminMenuGroups: { label: string; items: AdminMenuItem[] }[] = [
    {
        label: "Overview",
        items: [
            { title: "Dashboard", icon: LayoutDashboard, url: "/admin" },
        ],
    },
    {
        label: "Community",
        items: [
            { title: "Users", icon: Users, url: "/admin/users" },
            { title: "Team", icon: UserCog, url: "/admin/team" },
            { title: "People", icon: UserRound, url: "/admin/people" },
            { title: "Signups", icon: BarChart3, url: "/admin/signups" },
            { title: "Notifications", icon: Bell, url: "/admin/notifications" },
            { title: "QR campaigns", icon: QrCode, url: "/admin/qr" },
        ],
    },
    {
        label: "Content",
        items: [
            { title: "Cities", icon: Building2, url: "/admin/cities" },
            { title: "Meetings", icon: FileText, url: "/admin/meetings" },
            { title: "Reviews", icon: ClipboardCheck, url: "/admin/reviews" },
            { title: "Topics", icon: Tag, url: "/admin/topics" },
            { title: "Consultations", icon: MessageSquareText, url: "/admin/consultations" },
            { title: "Decisions", icon: Landmark, url: "/admin/decisions" },
            { title: "Offers", icon: Files, url: "/admin/offers" },
            { title: "Reports", icon: FileOutput, url: "/admin/reports" },
            { title: "Document templates", icon: LayoutTemplate, url: "/admin/document-templates" },
        ],
    },
    {
        label: "System",
        items: [
            { title: "Tasks", icon: List, url: "/admin/tasks" },
            { title: "Elasticsearch", icon: Search, url: "/admin/elasticsearch" },
            { title: "Cache", icon: RefreshCw, url: "/admin/cache" },
            { title: "Machine accounts", icon: Bot, url: "/admin/machines" },
            { title: "Mailbox", icon: Mailbox, url: MAILBOX_PAGE },
        ],
    },
];

/**
 * The menu entry a path belongs to. The longest matching prefix wins, so
 * "/admin" doesn't shadow its sub-pages and a nested route keeps its parent lit.
 */
export function findAdminMenuEntry(pathname: string): { group: string; item: AdminMenuItem } | undefined {
    return adminMenuGroups
        .flatMap(group => group.items.map(item => ({ group: group.label, item })))
        .filter(({ item }) => pathname === item.url || pathname.startsWith(item.url + "/"))
        .sort((a, b) => b.item.url.length - a.item.url.length)[0];
}
