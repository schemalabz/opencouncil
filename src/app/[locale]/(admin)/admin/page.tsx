import { Link } from '@/i18n/routing';
import { Bell, Clock, FileText, Landmark, Search, Send, Users } from 'lucide-react';
import { StatsCard } from '@/components/ui/stats-card';
import { Suspense } from 'react';
import { ReviewsOverviewWidget, ReviewsOverviewSkeleton } from '@/components/admin/reviews/ReviewsOverviewWidget';
import AdminWidgetErrorBoundary from '@/components/admin/AdminWidgetErrorBoundary';
import { getAdminDashboardStats } from '@/lib/db/adminStats';
import { getAdminRealms } from '@/lib/auth';
import { redirect } from '@/i18n/routing';
import { getLocale } from 'next-intl/server';
import { AdminPage, AdminPageHeader, AdminSection } from '@/components/admin/AdminPage';
import { DashboardButterfly } from '@/components/admin/DashboardButterfly';

export default async function Page() {
    // The dashboard counts users, searches and petitions across every realm: a superadmin's.
    if (await getAdminRealms() !== null) redirect({ href: '/admin/cities', locale: await getLocale() });
    const stats = await getAdminDashboardStats();

    const round1 = (n: number) => Math.round(n * 10) / 10;

    return (
        <AdminPage className="relative isolate">
            <AdminPageHeader
                title="Dashboard"
                description="An overview of users, content, and engagement across OpenCouncil."
            />
            <DashboardButterfly />

            <AdminSection title="Community">
                <StatsCard
                    columns={3}
                    items={[
                        {
                            title: 'Total users',
                            value: stats.users.total,
                            icon: <Users className="h-4 w-4" />,
                            description: `+${stats.users.newLast7Days} in last 7 days`,
                            trend: {
                                value: round1(stats.users.percentChange),
                                isPositive: stats.users.percentChange >= 0,
                            },
                        },
                        {
                            title: 'Notification signups',
                            value: stats.notifications.usersWithPreferences,
                            icon: <Bell className="h-4 w-4" />,
                            description: `+${stats.notifications.newPreferencesThisWeek} preferences this week`,
                        },
                        {
                            title: 'Petitions',
                            value: stats.petitions.total,
                            icon: <FileText className="h-4 w-4" />,
                            description: `+${stats.petitions.newThisWeek} this week`,
                        },
                    ]}
                />
            </AdminSection>

            <AdminSection title="This week">
                <StatsCard
                    columns={5}
                    items={[
                        {
                            title: 'Notifications sent',
                            value: stats.notifications.sentThisWeek,
                            icon: <Send className="h-4 w-4" />,
                            description: 'deliveries in the last 7 days',
                        },
                        {
                            title: 'Meetings added',
                            value: stats.content.meetingsAddedThisWeek,
                            icon: <FileText className="h-4 w-4" />,
                            description: `${stats.content.releasedOfThose} of which released`,
                        },
                        {
                            title: 'Meeting hours',
                            value: stats.content.meetingHoursThisWeek,
                            icon: <Clock className="h-4 w-4" />,
                            description: 'in the released meetings',
                        },
                        {
                            title: 'Supported cities',
                            value: stats.content.supportedCities,
                            icon: <Landmark className="h-4 w-4" />,
                            description: 'officially supported, all time',
                        },
                        {
                            title: 'Searches',
                            value: stats.engagement.searches.thisWeek,
                            icon: <Search className="h-4 w-4" />,
                            description: `${stats.engagement.searches.prevWeek} in the previous 7 days`,
                            trend: {
                                value: round1(stats.engagement.searches.percentChange),
                                isPositive: stats.engagement.searches.percentChange >= 0,
                            },
                        },
                    ]}
                />
            </AdminSection>

            {/* Boundary + Suspense: the widget's queries stream in without
                blocking the dashboard, and a widget failure degrades to one
                card instead of the whole route (issue #560's blast radius). */}
            <AdminSection
                title="Transcript reviews"
                aside={
                    // last30Days=false: the list then shows the same all-time
                    // population the widget counts.
                    <Link
                        href="/admin/reviews?last30Days=false"
                        className="text-sm text-muted-foreground hover:text-foreground"
                    >
                        View all →
                    </Link>
                }
            >
                <AdminWidgetErrorBoundary label="Transcript reviews">
                    <Suspense fallback={<ReviewsOverviewSkeleton />}>
                        <ReviewsOverviewWidget />
                    </Suspense>
                </AdminWidgetErrorBoundary>
            </AdminSection>
        </AdminPage>
    );
}
