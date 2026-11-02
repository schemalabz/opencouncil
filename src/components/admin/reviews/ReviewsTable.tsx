'use client'
import { useMemo, useState } from 'react';
import { ReviewListItem, ReviewDetail, getReviewProgressForMeeting } from '@/lib/db/reviews';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { realmPageUrl } from '@/lib/utils/realmPageUrl';
import { formatDurationMs, formatNumericDate } from '@/lib/formatters/time';
import { ExternalLink, AlertCircle, Clock, Info, Eye, CheckCircle, Loader2 } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { ReviewSessionsBreakdown } from './ReviewSessionsBreakdown';
import { MarkReviewCompleteButton } from './MarkReviewCompleteButton';
import { SendDocumentButton } from '@/components/admin/documents/SendDocumentButton';
import { ReviewerSelect } from './ReviewerSelect';
import type { ReviewerUser } from '@/lib/db/meetingReviewers';
import { useElapsedSince } from '@/hooks/useElapsedSince';
import { deadlineState, withElapsed } from '@/lib/reviews/sortReviews';
import { cn } from '@/lib/utils';

interface ReviewsTableProps {
  reviews: ReviewListItem[];
  /** When the server read the reviews, in epoch milliseconds. */
  readAt: number;
  superAdmins: ReviewerUser[];
  /** The viewer may send the transcript by hand, which only a superadmin may. */
  canSendDocuments: boolean;
}

const CLOCK_TICK_MS = 60 * 1000;

export function ReviewsTable({ reviews, readAt, superAdmins, canSendDocuments }: ReviewsTableProps) {
  const locale = useLocale();
  // The page can stay open across a deadline, and Back restores an old list,
  // so the waits follow a client clock from the time of the read.
  const elapsedMs = useElapsedSince(readAt, CLOCK_TICK_MS);
  const liveReviews = useMemo(
    () => reviews.map((review) => withElapsed(review, elapsedMs)),
    [reviews, elapsedMs],
  );
  const [selectedReviewId, setSelectedReviewId] = useState<{cityId: string, meetingId: string} | null>(null);
  const [selectedReviewDetail, setSelectedReviewDetail] = useState<ReviewDetail | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  
  const handleOpenDetail = async (cityId: string, meetingId: string) => {
    const meeting = { cityId, meetingId };
    setSelectedReviewId(meeting);
    setIsLoadingDetail(true);
    setSelectedReviewDetail(null);
    
    try {
      const detail = await getReviewProgressForMeeting(meeting);
      setSelectedReviewDetail(detail);
    } catch (error) {
      console.error('Failed to load review details:', error);
    } finally {
      setIsLoadingDetail(false);
    }
  };
  
  const handleCloseDetail = () => {
    setSelectedReviewId(null);
    setSelectedReviewDetail(null);
  };
  
  if (reviews.length === 0) {
    return (
      <div className="text-center py-12 border rounded-lg">
        <p className="text-muted-foreground">No reviews found matching the current filters.</p>
        <p className="text-sm text-muted-foreground mt-2">Try adjusting your filters to see more results.</p>
      </div>
    );
  }
  
  return (
    <>
    <Sheet open={!!selectedReviewId} onOpenChange={(open) => !open && handleCloseDetail()}>
    <div className="border rounded-lg">
      {/* Ten columns do not fit a 1280 px screen with the default cell padding.
          The columns whose content does not wrap get a width; the others share the rest.
          A narrower screen scrolls the table, so the shared columns keep a usable width. */}
      <Table className="min-w-[960px] [&_th]:px-2 [&_td]:px-2">
        <TableHeader>
          <TableRow>
            <TableHead>Admin Body</TableHead>
            <TableHead>Meeting</TableHead>
            <TableHead className="w-[132px]">Status</TableHead>
            <TableHead className="w-12 text-center">
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-help">📤</span>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="max-w-xs">
                      Transcript Sent - Shows whether the transcript has been emailed to the municipality.
                    </p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </TableHead>
            <TableHead>
              <div className="flex items-center gap-1">
                Progress
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger>
                      <Info className="h-3 w-3 text-muted-foreground" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="max-w-xs text-xs">
                        Progress is calculated based on the timestamp of the last user-edited utterance.
                        All utterances up to that point are considered reviewed.
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </TableHead>
            <TableHead>Edits</TableHead>
            <TableHead className="w-44">Reviewer</TableHead>
            <TableHead>
              <div className="flex items-center gap-1">
                Waiting
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger>
                      <Info className="h-3 w-3 text-muted-foreground" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="max-w-xs text-xs">
                        Time since the latest transcription finished. For a completed review,
                        the time from transcription until the review was marked complete.
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </TableHead>
            <TableHead className="w-36">
              <div className="flex items-center gap-1">
                Deadline
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger>
                      <Info className="h-3 w-3 text-muted-foreground" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="max-w-xs text-xs">
                        Time left until the review deadline: 48 hours after the transcription.
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </TableHead>
            <TableHead className="w-28 text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {liveReviews.map((review) => {
            const deadline = deadlineState(review);
            return (
            <TableRow
              key={`${review.cityId}-${review.meetingId}`}
              className={cn(
                deadline === 'overdue' && 'bg-red-50 hover:bg-red-100',
                deadline === 'dueSoon' && 'bg-amber-50 hover:bg-amber-100',
              )}
            >
              <TableCell className="font-medium">
                <div>
                  <div>{review.administrativeBodyName ?? "Χωρίς διοικητικό όργανο"}</div>
                  <div className="text-xs text-muted-foreground">{review.cityName}</div>
                </div>
              </TableCell>
              
              <TableCell>
                <div>
                  <div className="font-medium">{review.meetingName}</div>
                  <div className="text-sm text-muted-foreground">
                    {formatNumericDate(new Date(review.meetingDate))}
                  </div>
                </div>
              </TableCell>
              
              <TableCell>
                {review.status === 'needsReview' ? (
                  <Badge variant="destructive" className="flex items-center gap-1 w-fit">
                    <AlertCircle className="h-3 w-3" />
                    Needs Review
                  </Badge>
                ) : review.status === 'inProgress' ? (
                  <Badge variant="secondary" className="flex items-center gap-1 w-fit">
                    <Clock className="h-3 w-3" />
                    In Progress
                  </Badge>
                ) : (
                  <Badge variant="default" className="flex items-center gap-1 w-fit bg-green-600 hover:bg-green-700">
                    <CheckCircle className="h-3 w-3" />
                    Completed
                  </Badge>
                )}
              </TableCell>

              <TableCell className="text-center">
                {review.transcriptSent && (
                  <CheckCircle className="h-3 w-3 text-green-600 inline-block" />
                )}
              </TableCell>

              <TableCell>
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Progress value={review.progressPercentage} className="w-24" />
                    <span className="text-sm text-muted-foreground">
                      {review.progressPercentage}%
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {review.reviewedUtterances} / {review.totalUtterances} reviewed
                  </div>
                </div>
              </TableCell>
              
              <TableCell>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div className="cursor-help">
                        <div className="text-sm">
                          <span className="font-medium text-blue-600">
                            {review.userEditedUtterances}
                          </span>
                          {' '}manual
                        </div>
                        <div className="text-xs text-muted-foreground">
                          <span className="font-medium text-green-600">
                            {review.taskEditedUtterances}
                          </span>
                          {' '}automated
                        </div>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="text-xs space-y-1">
                        <p><strong>Manual edits:</strong> Changes made by human reviewers</p>
                        <p><strong>Automated edits:</strong> Fixes applied by fixTranscript task</p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </TableCell>
              
              <TableCell>
                <ReviewerSelect review={review} superAdmins={superAdmins} />
              </TableCell>
              
              <TableCell>
                <div className="space-y-0.5">
                  <div className="text-sm">
                    {review.reviewWaitMs !== null ? formatDurationMs(review.reviewWaitMs) : '-'}
                  </div>
                  {review.reviewedAt && (
                    <div className="text-xs text-muted-foreground">until review</div>
                  )}
                </div>
              </TableCell>

              <TableCell>
                <DeadlineCell review={review} state={deadline} />
              </TableCell>
              
              <TableCell className="text-right">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleOpenDetail(review.cityId, review.meetingId)}
                >
                  <Eye className="h-4 w-4 mr-2" />
                  Details
                  </Button>
              </TableCell>
            </TableRow>
          );
          })}
        </TableBody>
      </Table>
    </div>
    
    {/* Sheet for detailed review information */}
    {selectedReviewId && (
      <SheetContent className="sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Review Details</SheetTitle>
          <SheetDescription>
            {selectedReviewDetail ? `${selectedReviewDetail.cityName} - ${selectedReviewDetail.meetingName}` : 'Loading...'}
          </SheetDescription>
        </SheetHeader>
        
        {isLoadingDetail && (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        )}
        
        {!isLoadingDetail && selectedReviewDetail && (
        <div className="mt-6">
          {/* Overview Section */}
          <div className="space-y-4 mb-6 pb-6 border-b">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="text-sm text-muted-foreground mb-1">Meeting Date</div>
                <div className="font-medium">{formatNumericDate(new Date(selectedReviewDetail.meetingDate))}</div>
              </div>
              <div>
                <div className="text-sm text-muted-foreground mb-1">Status</div>
                <div>
                  {selectedReviewDetail.status === 'needsReview' ? (
                    <Badge variant="destructive" className="flex items-center gap-1 w-fit">
                      <AlertCircle className="h-3 w-3" />
                      Needs Review
                    </Badge>
                  ) : selectedReviewDetail.status === 'inProgress' ? (
                    <Badge variant="secondary" className="flex items-center gap-1 w-fit">
                      <Clock className="h-3 w-3" />
                      In Progress
                    </Badge>
                  ) : (
                    <Badge variant="default" className="flex items-center gap-1 w-fit bg-green-600 hover:bg-green-700">
                      <CheckCircle className="h-3 w-3" />
                      Completed
                    </Badge>
                  )}
                </div>
              </div>
              <div>
                <div className="text-sm text-muted-foreground mb-1">Progress</div>
                <div className="flex items-center gap-2">
                  <Progress value={selectedReviewDetail.progressPercentage} className="w-24" />
                  <span className="text-sm">{selectedReviewDetail.progressPercentage}%</span>
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {selectedReviewDetail.reviewedUtterances} / {selectedReviewDetail.totalUtterances} reviewed
                </div>
              </div>
              <div>
                <div className="text-sm text-muted-foreground mb-1">Edits</div>
                <div className="text-sm">
                  <span className="font-medium text-blue-600">{selectedReviewDetail.userEditedUtterances}</span> manual
                </div>
                <div className="text-xs text-muted-foreground">
                  <span className="font-medium text-green-600">{selectedReviewDetail.taskEditedUtterances}</span> automated
                </div>
              </div>
            </div>
            
            {/* Reviewers */}
            {selectedReviewDetail.reviewers.length > 0 && (
              <div>
                <div className="text-sm text-muted-foreground mb-2">Reviewers</div>
                <div className="space-y-2">
                  {selectedReviewDetail.reviewers.map((reviewer) => (
                    <div key={reviewer.userId} className="flex items-center justify-between text-sm">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{reviewer.userName || reviewer.userEmail}</span>
                        {selectedReviewDetail.primaryReviewer?.userId === reviewer.userId && (
                          <Badge variant="default" className="text-xs">Primary</Badge>
                        )}
                      </div>
                      <span className="text-muted-foreground">
                        {reviewer.editCount} edit{reviewer.editCount !== 1 ? 's' : ''}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          
          {/* Unified Timeline */}
          {selectedReviewDetail.unifiedReviewSessions.length > 0 && (
            <ReviewSessionsBreakdown
              sessions={selectedReviewDetail.unifiedReviewSessions}
              totalReviewTimeMs={selectedReviewDetail.totalReviewTimeMs}
              meetingDurationMs={selectedReviewDetail.meetingDurationMs}
              reviewEfficiency={selectedReviewDetail.totalReviewEfficiency}
            />
          )}
          
          {/* Action Buttons */}
          <div className="mt-6 pt-6 border-t space-y-3">
            <MarkReviewCompleteButton
              cityId={selectedReviewDetail.cityId}
              meetingId={selectedReviewDetail.meetingId}
              isCompleted={selectedReviewDetail.reviewedAt !== null}
              onSuccess={handleCloseDetail}
            />

            {canSendDocuments && (
              <SendDocumentButton
                cityId={selectedReviewDetail.cityId}
                meetingId={selectedReviewDetail.meetingId}
                kind="transcript"
                isSent={selectedReviewDetail.transcriptSent}
                onSuccess={handleCloseDetail}
              />
            )}

            <Link href={realmPageUrl(selectedReviewDetail.siteUrl, locale, `/${selectedReviewDetail.cityId}/${selectedReviewDetail.meetingId}/transcript`)}>
              <Button variant="outline" className="w-full">
                <ExternalLink className="h-4 w-4 mr-2" />
                Go to Transcript Review
              </Button>
            </Link>
          </div>
        </div>
        )}
      </SheetContent>
    )}
  </Sheet>
    </>
  );
}



function DeadlineCell({ review, state }: { review: ReviewListItem; state: ReturnType<typeof deadlineState> }) {
  const left = review.deadlineLeftMs;
  if (left === null) return <span className="text-sm">-</span>;
  if (review.reviewedAt) {
    return (
      <div className="text-sm text-muted-foreground">
        {left >= 0 ? 'On time' : `${formatDurationMs(-left)} late`}
      </div>
    );
  }
  if (state === 'overdue') {
    return <Badge variant="destructive" className="w-fit rounded-md">{formatDurationMs(-left)} overdue</Badge>;
  }
  if (state === 'dueSoon') {
    return <Badge className="w-fit rounded-md bg-amber-500 hover:bg-amber-600">{formatDurationMs(left)} left</Badge>;
  }
  return <div className="text-sm">{formatDurationMs(left)} left</div>;
}
