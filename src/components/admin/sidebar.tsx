"use client"

import Image from "next/image";
import { Link, usePathname } from "@/i18n/routing";
import {
    Sidebar,
    SidebarContent,
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
    SidebarTrigger,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { SUPERADMIN_ADMIN_PAGES } from "@/lib/admin/superadminPages";
import { MAILBOX_PAGE, adminMenuGroups, findAdminMenuEntry } from "./navigation";

export function AdminSidebar({ superadmin, mailbox }: { superadmin: boolean; mailbox: boolean }) {
    const { isMobile, setOpenMobile } = useSidebar();
    const activeUrl = findAdminMenuEntry(usePathname())?.item.url;
    const groups = adminMenuGroups
        .map(group => ({ ...group, items: group.items.filter(item => (superadmin || !SUPERADMIN_ADMIN_PAGES.has(item.url)) && (mailbox || item.url !== MAILBOX_PAGE)) }))
        .filter(group => group.items.length > 0);

    const handleMenuItemClick = () => {
        if (isMobile) {
            setOpenMobile(false);
        }
    };

    return (
        <Sidebar collapsible="icon" className="top-0 h-dvh border-r-0!">
            <div className="flex h-16 shrink-0 items-center gap-1 pl-2.5 pr-3 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
                {/* Gone at 48px: at this width the rail is a tool strip, and the
                    mark is back the moment it opens. The 40px box carries an 18px
                    wordmark: see the note in components/layout/Logo.tsx. */}
                <Link href="/" className="flex min-w-0 items-center hover:no-underline group-data-[collapsible=icon]:hidden">
                    <Image src="/logo.png" alt="" width={120} height={120} className="h-10 w-auto object-contain" />
                    <span className="-ml-1 truncate text-lg text-foreground">OpenCouncil</span>
                </Link>
                <SidebarTrigger className="ml-auto h-7 w-7 shrink-0 text-muted-foreground group-data-[collapsible=icon]:ml-0 [&_svg]:size-4" />
            </div>
            <SidebarContent className="gap-0 pb-3">
                {groups.map(group => (
                    <SidebarGroup key={group.label} className="py-1.5">
                        {/* The first group is the dashboard alone; a label over one item is noise. */}
                        {group.items.length > 1 && (
                            <SidebarGroupLabel className="h-6 text-muted-foreground">{group.label}</SidebarGroupLabel>
                        )}
                        <SidebarGroupContent>
                            <SidebarMenu className="gap-px">
                                {group.items.map(item => {
                                    const active = item.url === activeUrl;
                                    return (
                                        <SidebarMenuItem key={item.title}>
                                            <SidebarMenuButton
                                                asChild
                                                onClick={handleMenuItemClick}
                                                isActive={active}
                                                tooltip={item.title}
                                                className={cn(
                                                    "h-[30px] gap-2.5 max-md:h-10",
                                                    active && "bg-white! text-foreground! shadow-[0_0_0_1px_hsl(var(--border)),0_1px_2px_rgb(0_0_0/0.04)]",
                                                )}
                                            >
                                                <Link href={item.url} aria-current={active ? "page" : undefined} className="hover:no-underline">
                                                    <item.icon strokeWidth={1.6} className={active ? "text-orange" : "text-muted-foreground"} />
                                                    <span>{item.title}</span>
                                                </Link>
                                            </SidebarMenuButton>
                                        </SidebarMenuItem>
                                    );
                                })}
                            </SidebarMenu>
                        </SidebarGroupContent>
                    </SidebarGroup>
                ))}
            </SidebarContent>
        </Sidebar>
    );
}
