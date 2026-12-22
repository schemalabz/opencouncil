"use client";

import Header from "@/components/layout/Header";
import { usePathname } from "@/i18n/routing";
import { findAdminMenuEntry } from "./navigation";

/** The site header, one row high, with the current page as its last crumb. */
export function AdminHeader() {
    const entry = findAdminMenuEntry(usePathname());
    const path = [{ name: "Admin", link: "/admin" }];
    if (entry && entry.item.url !== "/admin") path.push({ name: entry.item.title, link: entry.item.url });

    return (
        <Header
            path={path}
            showSidebarTrigger
            inset
            noContainer
            compact
            className="relative z-10 shrink-0"
        />
    );
}
