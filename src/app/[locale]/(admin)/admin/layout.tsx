import { AdminSidebar } from "@/components/admin/sidebar"
import { SidebarProvider } from "@/components/ui/sidebar"
import { AdminHeader } from "@/components/admin/AdminHeader"
import { getAdminRealms, getCurrentUser } from "@/lib/auth"
import { holdsEmails } from "@/lib/deployment"
import { redirect } from "next/navigation";
import React from "react"
import { Metadata } from "next"
import "./admin.css"

// Auth-gated admin tree — nothing to index; covers every /admin/* page.
export const metadata: Metadata = {
    robots: { index: false, follow: false },
};

export default async function Layout({ children }: { children: React.ReactNode }) {
    const user = await getCurrentUser();
    if (!user) redirect("/sign-in");
    const realms = await getAdminRealms();

    return (
        <SidebarProvider data-admin-shell="" style={{ "--sidebar-width": "14.5rem" } as React.CSSProperties}>
            {/* The nav lies on the paper; the page is a sheet on top of it. */}
            <div className="flex h-dvh w-full overflow-hidden bg-sidebar">
                <AdminSidebar superadmin={realms === null} mailbox={holdsEmails()} />
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background md:my-2 md:mr-2 md:rounded-xl md:border md:shadow-[0_1px_3px_rgb(0_0_0/0.04)]">
                    <AdminHeader />
                    <main id="main-content" className="relative flex-1 overflow-auto scrollbar-thin">
                        {children}
                    </main>
                </div>
            </div>
        </SidebarProvider>
    );
}
