import { getMeetingsNeedingReview, getReviewers, type ReviewListItem } from '@/lib/db/reviews';
import { getMeetingUploadLists } from '@/lib/db/meetings';
import { getSuperAdmins } from '@/lib/db/meetingReviewers';
import { ExpandableMetricCard } from '@/components/admin/reviews/ExpandableMetricCard';
import { ReviewsTable } from '@/components/admin/reviews/ReviewsTable';
import { ReviewFilters } from '@/components/admin/reviews/ReviewFilters';
import { parseReviewSort, sortReviews } from '@/lib/reviews/sortReviews';
import { ReviewVolumeChart } from '@/components/admin/reviews/ReviewVolumeChart';
import { Last30DaysFilter } from '@/components/admin/reviews/Last30DaysFilter';
import { formatDistanceToNow } from 'date-fns';
import { formatDurationMs } from '@/lib/formatters/time';
import { Card, CardContent } from '@/components/ui/card';
import { getAdminRealms } from '@/lib/auth';
import { AdminPage, AdminPageHeader } from '@/components/admin/AdminPage';

interface PageProps {
  searchParams: Promise<{
    show?: 'needsAttention' | 'all' | 'completed';
    reviewerId?: string;
    last30Days?: string;
    sort?: string;
  }>;
}

function filterReviewsByShow(reviews: ReviewListItem[], show: 'needsAttention' | 'all' | 'completed'): ReviewListItem[] {
  switch (show) {
    case 'needsAttention':
      return reviews.filter(r => r.status !== 'completed');
    case 'completed':
      return reviews.filter(r => r.status === 'completed');
    case 'all':
    default:
      return reviews;
  }
}

function calculateReviewMetrics(reviews: ReviewListItem[]) {
  const needsReviewMeetings = reviews.filter(m => m.status !== 'completed');

  const needsReviewDuration = needsReviewMeetings.reduce(
    (sum, meeting) => sum + meeting.meetingDurationMs,
    0
  );

  const oldestNeedsReview = needsReviewMeetings.length > 0
    ? needsReviewMeetings.reduce((oldest, meeting) =>
      meeting.meetingDate < oldest ? meeting.meetingDate : oldest,
      needsReviewMeetings[0].meetingDate
    )
    : null;

  return {
    needsReview: needsReviewDuration,
    oldestNeedsReview,
  };
}

export default async function ReviewsPage(props: PageProps) {
  // This page returns reviewer PII and the full review queue. The (admin)
  // layout guard does not re-run on RSC navigation, so gate here too. The
  // review functions read the viewer's realms themselves; the upload lists take them.
  const realms = await getAdminRealms();
  const searchParams = await props.searchParams;
  const { show = 'needsAttention', reviewerId, last30Days } = searchParams;
  const sort = parseReviewSort(searchParams.sort);
  const last30DaysBool = last30Days !== 'false';

  // Fetch all meetings once (with reviewerId filter if specified), then filter client-side
  const [allReviews, reviewers, superAdmins, uploadLists] = await Promise.all([
    getMeetingsNeedingReview({ show: 'all', reviewerId, last30Days: last30DaysBool }),
    getReviewers(),
    // Only a superadmin assigns a review, so only a superadmin gets the list.
    realms === null ? getSuperAdmins() : [],
    getMeetingUploadLists(last30DaysBool, realms)
  ]);
  const readAt = Date.now();

  // Filter for table display
  const reviews = sortReviews(filterReviewsByShow(allReviews, show), sort);

  // Calculate metrics from all reviews (not filtered by show, but respects reviewerId)
  const reviewMetrics = calculateReviewMetrics(allReviews);

  return (
    <AdminPage>
      <AdminPageHeader
        title="Transcript reviews"
        count={`${reviews.length} ${reviews.length === 1 ? 'meeting' : 'meetings'}`}
        description="Track and manage human review progress on meeting transcripts"
        actions={<Last30DaysFilter last30Days={last30DaysBool} />}
      />

      {/* Metrics Display */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
        <Card>
          <CardContent className="p-0 px-5 py-4">
            <div className="text-[13px] leading-5 text-muted-foreground">
              Meeting time needs review
            </div>
            <div className="mt-2 text-[1.75rem] leading-8 tracking-[-0.02em]">{formatDurationMs(reviewMetrics.needsReview)}</div>
            {reviewMetrics.oldestNeedsReview && (
              <div className="text-xs text-muted-foreground mt-1">
                Oldest: {formatDistanceToNow(reviewMetrics.oldestNeedsReview, { addSuffix: true })}
              </div>
            )}
          </CardContent>
        </Card>
        <ExpandableMetricCard
          items={uploadLists.needsUpload}
          label="Meetings need upload"
          subtext={uploadLists.needsUpload.length > 0
            ? `Oldest: ${formatDistanceToNow(uploadLists.needsUpload[0].dateTime, { addSuffix: true })}`
            : undefined}
          timeDisplay="relative"
        />
        <ExpandableMetricCard
          items={uploadLists.scheduled}
          label="Meetings scheduled"
          subtext={uploadLists.scheduled.length > 0
            ? `Earliest: ${formatDistanceToNow(uploadLists.scheduled[0].dateTime, { addSuffix: true })}`
            : undefined}
          timeDisplay="absolute"
        />
      </div>

      {/* Not affected by the 30-day filter */}
      <ReviewVolumeChart />

      <div className="flex flex-col md:flex-row gap-4">
        <ReviewFilters
          show={show}
          reviewerId={reviewerId}
          reviewers={reviewers}
          sort={sort}
        />
      </div>

      <ReviewsTable reviews={reviews} readAt={readAt} superAdmins={superAdmins} canSendDocuments={realms === null} />
    </AdminPage>
  );
}

