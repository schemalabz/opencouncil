import { getReviewStats } from '@/lib/db/reviews';
import { StatsCard } from '@/components/ui/stats-card';
import { AlertCircle, CalendarCheck, CheckCircle2, Clock } from 'lucide-react';

export function ReviewsOverviewSkeleton() {
  return (
    // Mirrors StatsCard's ruled strip so the section does not shift when the
    // streamed content replaces the fallback.
    <div className="grid animate-pulse grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="h-[7.125rem] bg-card" />
      ))}
    </div>
  );
}

export async function ReviewsOverviewWidget() {
  const stats = await getReviewStats();

  return (
    <StatsCard
      columns={4}
      items={[
        {
          title: 'Needs review',
          value: stats.needsReview,
          icon: <AlertCircle className="h-4 w-4" />,
          description: 'no user edits yet, all time',
        },
        {
          title: 'In progress',
          value: stats.inProgress,
          icon: <Clock className="h-4 w-4" />,
          description: 'has user edits, all time',
        },
        {
          title: 'Completed today',
          value: stats.completedToday,
          icon: <CheckCircle2 className="h-4 w-4" />,
          description: 'human reviews finished today',
        },
        {
          title: 'Completed this week',
          value: stats.completedThisWeek,
          icon: <CalendarCheck className="h-4 w-4" />,
          description: 'since the start of the week',
        },
      ]}
    />
  );
}
