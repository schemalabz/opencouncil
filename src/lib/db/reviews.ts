import 'server-only';
import { Prisma, Realm } from '@prisma/client';
import prisma from './prisma';
import { buildDateFilter } from './reviews/dateFilters';
import { CUSTOMER_CITY_WHERE } from '../cityStatus';
import { unattendedMeetingWhere } from '@/lib/utils/youthCouncil';
import { getAdminRealms, withUserAuthorizedToEdit } from '@/lib/auth';
import { meetingDisplayName, meetingLabel } from '@/lib/meetingName';
import { realmBaseUrl } from '@/lib/utils/realmBaseUrl';
import { reviewerUserSelect, type ReviewerUser } from './meetingReviewers';
import { peopleOnly } from './types/user';
import { REVIEW_DEADLINE_MS } from '@/lib/reviews/sortReviews';
import { shownReviewer } from '@/lib/reviews/reviewStatus';

/**
 * The cities the review dashboard covers: customer cities of the realms the
 * viewer administers (null: every realm). The dashboard functions read the
 * viewer's realms themselves through getAdminRealms. getReviewQueue does not:
 * its caller passes the realms.
 */
const reviewCityWhere = (realms: Realm[] | null): Prisma.CityWhereInput => ({
  ...CUSTOMER_CITY_WHERE,
  ...(realms ? { realm: { in: realms } } : {}),
});

// ============================================================================
// SHARED PRISMA PATTERNS
// ============================================================================

/**
 * Meeting identifier type for consistent parameter passing
 */
type MeetingId = {
  cityId: string;
  meetingId: string;
};

/**
 * Reusable WHERE clause builders for consistent queries
 * All functions accept MeetingId to avoid param order mistakes
 */
const whereClause = {
  /** Match utterances by meeting */
  utterancesByMeeting: ({ cityId, meetingId }: MeetingId): Prisma.UtteranceWhereInput => ({
    speakerSegment: { meetingId, cityId },
  }),

  /** Match user edits by meeting */
  userEditsByMeeting: ({ cityId, meetingId }: MeetingId): Prisma.UtteranceEditWhereInput => ({
    editedBy: 'user',
    utterance: {
      speakerSegment: { meetingId, cityId },
    },
  }),

  /** Match succeeded task statuses for review tracking */
  reviewTaskStatuses: (): Prisma.TaskStatusWhereInput => ({
    type: { in: ['transcribe', 'fixTranscript', 'humanReview'] },
    status: 'succeeded'
  }),
};

/**
 * Reusable SELECT/INCLUDE patterns
 */
const selectPattern = {
  /** User info for reviewers */
  user: { id: true, name: true, email: true } as const,

  /** City name, and the realm whose domain the links to the meeting use */
  cityName: { name: true, timezone: true, realm: true } as const,
};

/**
 * Reusable INCLUDE patterns for meetings with review data
 */
const includePattern = {
  /** Basic meeting info with city and relevant task statuses */
  meetingWithReviewInfo: () => ({
    city: { select: selectPattern.cityName },
    administrativeBody: { select: { id: true, name: true, name_en: true } },
    taskStatuses: {
      where: whereClause.reviewTaskStatuses(),
      // Only the fields hasSucceededTask and getReviewWait read. The full
      // rows carry the request/response payloads (~1.7 GB across
      // production), which overflow the engine's result buffer on
      // unfiltered lists (#303).
      select: { type: true, status: true, updatedAt: true }
    },
    // The sent transcript, recorded as a document send (#874)
    documentSends: {
      where: { kind: 'transcript', status: 'sent' } satisfies Prisma.DocumentSendWhereInput,
      select: { id: true },
    },
  }),

  /**
   * The review list of the superadmin dashboard: the meeting info plus the
   * assigned reviewer. The assignment is team-internal, so the city-scoped
   * detail (getReviewProgressForMeeting) does not load it. A relation
   * include, so Prisma loads it in its own small query and the edit
   * aggregation in getAggregatedMeetingStatsBatch stays unchanged.
   */
  reviewListItem: () => ({
    ...includePattern.meetingWithReviewInfo(),
    meetingReviewer: { select: { user: { select: reviewerUserSelect } } },
  }),

  /** Utterances with user edits for session calculation */
  utterancesForSessions: () => ({
    utteranceEdits: {
      where: { editedBy: 'user' as const },
      include: {
        user: { select: selectPattern.user }
      },
      orderBy: { createdAt: 'asc' as const }
    }
  }),
};

/**
 * Helper to build meeting composite key
 */
const meetingKey = (cityId: string, meetingId: string) => ({
  cityId_id: { cityId, id: meetingId }
});

// ============================================================================
// SHARED TYPES
// ============================================================================

/**
 * Reviewer information structure
 * Used consistently across the review tracking system
 */
export interface ReviewerInfo {
  userId: string;
  userName: string | null;
  userEmail: string;
  editCount: number;
}

/**
 * Utterance with nested edits structure
 * Used for session calculation - matches the shape we load for sessions
 */
export type UtteranceWithEdits = Prisma.UtteranceGetPayload<{
  include: {
    utteranceEdits: {
      include: {
        user: {
          select: {
            id: true;
            name: true;
            email: true;
          }
        }
      }
    }
  }
}>;

// ============================================================================
// EXPORTED INTERFACES
// ============================================================================

export type ReviewStatus = 'needsReview' | 'inProgress' | 'completed';

export interface ReviewStats {
  needsReview: number;
  inProgress: number;
  completedToday: number;
  completedThisWeek: number;
}

/**
 * Light review data for list view (no session calculations)
 */
export interface ReviewListItem {
  meetingId: string;
  cityId: string;
  cityName: string;
  /** The base URL of the city's realm domain, where the meeting pages live. */
  siteUrl: string;
  administrativeBodyName: string | null;
  meetingName: string;
  meetingDate: Date;
  status: ReviewStatus;
  totalUtterances: number;
  reviewedUtterances: number;
  userEditedUtterances: number;
  taskEditedUtterances: number;
  progressPercentage: number;
  reviewers: ReviewerInfo[];
  primaryReviewer: ReviewerInfo | null;
  /** The superadmin assigned on the dashboard. When set, the dashboard shows this person as the reviewer. */
  assignedReviewer: ReviewerUser | null;
  firstEditAt: Date | null;
  lastEditAt: Date | null;
  meetingDurationMs: number;
  /**
   * The recording time that nobody reviewed yet: from the end of the last
   * utterance that counts as reviewed (see reviewedUtterances) to the end of
   * the transcript. The full duration when nobody edited it, and 0 after the review.
   */
  leftToReviewMs: number;
  /** When the latest succeeded transcribe task finished. */
  transcribedAt: Date | null;
  /**
   * How long the latest transcript has waited for its review: until
   * reviewedAt, else until now.
   */
  reviewWaitMs: number | null;
  /**
   * The humanReview that stopped the clock, or null while it runs. It differs
   * from status: a meeting reviewed before a re-transcription is still
   * completed, but its new transcript waits.
   */
  reviewedAt: Date | null;
  /**
   * The time from the end of the wait until the review deadline, which is
   * REVIEW_DEADLINE_MS after transcribedAt. It is negative after the deadline.
   * For a completed review it is the margin at the moment of the review.
   */
  deadlineLeftMs: number | null;
  transcriptSent: boolean;
}

/**
 * Full review data with session calculations (for detail view)
 */
/** The detail of one meeting. City admins can read it, so it leaves out the team-internal assignment. */
export interface ReviewDetail extends Omit<ReviewListItem, 'assignedReviewer' | 'deadlineLeftMs' | 'leftToReviewMs'> {
  estimatedReviewTimeMs: number;
  reviewSessions: number;
  unifiedReviewSessions: UnifiedReviewSession[];
  totalReviewTimeMs: number;
  totalReviewEfficiency: number | null;
  reviewEfficiency: number | null;
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Filter edits to only include user-made edits
 */
function isUserEdit(edit: UtteranceWithEdits['utteranceEdits'][0]): boolean {
  return edit.editedBy === 'user';
}

/**
 * Calculate the duration of an utterance in seconds
 */
function getUtteranceDurationSeconds(utterance: Pick<UtteranceWithEdits, 'startTimestamp' | 'endTimestamp'>): number {
  return utterance.endTimestamp - utterance.startTimestamp;
}

/**
 * Check if a task type has a succeeded status in a list of task statuses
 */
function hasSucceededTask(
  taskStatuses: Array<{ type: string; status: string }>,
  type: string
): boolean {
  return taskStatuses.some(t => t.type === type && t.status === 'succeeded');
}

/**
 * When the latest succeeded task of a type finished. A task's updatedAt is
 * the moment it became succeeded: transcribe through the task callback,
 * humanReview because it is created succeeded.
 */
function latestSucceededAt(
  taskStatuses: Array<{ type: string; status: string; updatedAt: Date }>,
  type: string
): Date | null {
  let latest: Date | null = null;
  for (const t of taskStatuses) {
    if (t.type === type && t.status === 'succeeded' && (!latest || t.updatedAt > latest)) {
      latest = t.updatedAt;
    }
  }
  return latest;
}

/**
 * The time since transcription. The latest transcribe starts the clock, so a
 * re-transcription restarts it. A humanReview stops it only when it came
 * after that transcribe: an older one reviewed the previous transcript.
 */
function getReviewWait(
  taskStatuses: Array<{ type: string; status: string; updatedAt: Date }>,
  now: Date
): Pick<ReviewListItem, 'transcribedAt' | 'reviewWaitMs' | 'reviewedAt'> {
  const transcribedAt = latestSucceededAt(taskStatuses, 'transcribe');
  if (!transcribedAt) {
    return { transcribedAt: null, reviewWaitMs: null, reviewedAt: null };
  }
  const latestReview = latestSucceededAt(taskStatuses, 'humanReview');
  const reviewedAt = latestReview && latestReview >= transcribedAt ? latestReview : null;
  const end = reviewedAt ?? now;
  return { transcribedAt, reviewWaitMs: end.getTime() - transcribedAt.getTime(), reviewedAt };
}

/**
 * Determine review status based on task completion and progress
 */
function determineReviewStatus(
  hasTranscribe: boolean,
  hasHumanReview: boolean,
  reviewedUtterances: number
): ReviewStatus {
  if (!hasTranscribe) {
    throw new Error('Cannot determine status for meeting without transcribe');
  }

  if (hasHumanReview) {
    return 'completed';
  }

  if (reviewedUtterances === 0) {
    return 'needsReview';
  }

  return 'inProgress';
}

// ============================================================================
// REVIEW TIME ESTIMATION ALGORITHM
// ============================================================================
//
// This algorithm estimates the actual time a reviewer spent working on a
// transcript, excluding breaks and interruptions.
//
// KEY INSIGHT: The gap between edits includes both:
// 1. Time spent reading/reviewing utterances that didn't need editing
// 2. Breaks/interruptions (coffee, meetings, etc.)
//
// APPROACH: We use utterance durations to separate work from breaks:
// - Calculate expected review time based on audio duration of utterances
// - If actual time exceeds expected + threshold, it's a break (new session)
// - Sum up all session durations for total review time
//
// EXAMPLE:
// Edit at 10:00 on utterance #100
// Edit at 10:25 on utterance #300
// Utterances 101-299 total audio: 15 minutes
// Expected review time: 15 min × 1.5 = 22.5 minutes
// Actual time: 25 minutes
// Excess: 2.5 minutes → Still same session (minor pause)
//
// But if actual time was 45 minutes:
// Excess: 22.5 minutes → New session (took a break)
// ============================================================================

/**
 * Configuration for review time estimation
 * 
 * These values can be tuned based on observed reviewer behavior.
 * If you need to access these values from client components, create a separate config file.
 */
const REVIEW_TIME_CONFIG = {
  // How much slower than audio speed do people review?
  // 1.0 = same as speaking speed
  // 1.5 = 50% slower (recommended - allows time to read, think)
  // 2.0 = twice as slow (very careful review)
  REVIEW_SPEED_MULTIPLIER: 1.5,

  // Maximum "excess time" before we consider it a break (in minutes)
  // This is time beyond the expected review duration
  MAX_EXCESS_TIME_MINUTES: 10,

  // Time to add at the end of each session (wrap-up time)
  SESSION_BUFFER_MINUTES: 2,

  // Minimum time to credit for a single edit (in minutes)
  SINGLE_EDIT_TIME_MINUTES: 3,
} as const;

// Export session type for UI components
export interface ReviewSession {
  startTime: Date;
  endTime: Date;
  utterancesCovered: number;
  durationMs: number;
  meetingStartTimestamp: number; // Start timestamp of the earliest utterance edited in this session (in seconds)
  meetingEndTimestamp: number; // End timestamp of the latest utterance edited in this session (in seconds)
  reviewerId: string;
  reviewerName: string | null;
  reviewerEmail: string;
}

// Unified session across all reviewers
export interface UnifiedReviewSession extends ReviewSession {
  isPrimaryReviewer: boolean;
}

/**
 * Edited utterance with timestamp and metadata
 */
interface EditedUtterance {
  utteranceIndex: number;
  utterance: UtteranceWithEdits;
  firstEditTime: Date;
  reviewerName: string | null;
  reviewerEmail: string;
}

/**
 * Helper function to build a session from a range of edited utterances
 */
function buildSession(
  editedUtterances: EditedUtterance[],
  startIdx: number,
  endIdx: number,
  reviewerId: string
): ReviewSession {
  const sessionEdits = editedUtterances.slice(startIdx, endIdx + 1);
  const startTime = sessionEdits[0].firstEditTime;
  const endTime = sessionEdits[sessionEdits.length - 1].firstEditTime;

  // Calculate session duration (time from first to last edit + buffer)
  const sessionDurationMs = endTime.getTime() - startTime.getTime();
  const bufferMs = REVIEW_TIME_CONFIG.SESSION_BUFFER_MINUTES * 60 * 1000;

  // Count unique utterances
  const utteranceIndices = new Set(sessionEdits.map(e => e.utteranceIndex));

  // Find meeting timestamp range covered
  const sessionUtterances = sessionEdits.map(e => e.utterance);
  const meetingStartTimestamp = Math.min(...sessionUtterances.map(u => u.startTimestamp));
  const meetingEndTimestamp = Math.max(...sessionUtterances.map(u => u.endTimestamp));

  return {
    startTime,
    endTime,
    utterancesCovered: utteranceIndices.size,
    durationMs: Math.max(0, sessionDurationMs) + bufferMs,
    meetingStartTimestamp,
    meetingEndTimestamp,
    reviewerId,
    reviewerName: sessionEdits[0].reviewerName,
    reviewerEmail: sessionEdits[0].reviewerEmail,
  };
}

/**
 * Calculate estimated review time for a reviewer
 * 
 * Leverages the nested structure of utterances with their edits.
 * For utterances with multiple edits, uses the FIRST edit timestamp (initial review).
 * 
 * @param reviewerId - User ID of the reviewer
 * @param allUtterances - All utterances in the meeting (already sorted by position with nested edits)
 * @returns Estimated review time in milliseconds and session breakdown
 */
function calculateReviewTime(
  reviewerId: string,
  allUtterances: UtteranceWithEdits[]
): { totalTimeMs: number; sessions: ReviewSession[] } {
  // Collect edited utterances with timestamps
  const editedUtterances: EditedUtterance[] = [];

  for (let i = 0; i < allUtterances.length; i++) {
    const utterance = allUtterances[i];

    // Find first edit by this reviewer on this utterance
    const reviewerEditsOnThis = utterance.utteranceEdits
      .filter(e => isUserEdit(e) && e.user?.id === reviewerId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    if (reviewerEditsOnThis.length > 0) {
      const firstEdit = reviewerEditsOnThis[0];
      editedUtterances.push({
        utteranceIndex: i,
        utterance,
        firstEditTime: firstEdit.createdAt,
        reviewerName: firstEdit.user?.name ?? null,
        reviewerEmail: firstEdit.user?.email ?? '',
      });
    }
  }

  if (editedUtterances.length === 0) {
    return { totalTimeMs: 0, sessions: [] };
  }

  // Handle single edit case
  if (editedUtterances.length === 1) {
    const singleEditTimeMs = REVIEW_TIME_CONFIG.SINGLE_EDIT_TIME_MINUTES * 60 * 1000;
    const edited = editedUtterances[0];
    const session: ReviewSession = {
      startTime: edited.firstEditTime,
      endTime: edited.firstEditTime,
      utterancesCovered: 1,
      durationMs: singleEditTimeMs,
      meetingStartTimestamp: edited.utterance.startTimestamp,
      meetingEndTimestamp: edited.utterance.endTimestamp,
      reviewerId,
      reviewerName: edited.reviewerName,
      reviewerEmail: edited.reviewerEmail,
    };

    return {
      totalTimeMs: singleEditTimeMs,
      sessions: [session]
    };
  }

  // Sort edited utterances by EDIT TIME (chronologically)
  // This ensures session times flow forward even if reviewer jumped around
  editedUtterances.sort((a, b) => a.firstEditTime.getTime() - b.firstEditTime.getTime());

  // Detect sessions by analyzing gaps between consecutive edits
  const sessions: ReviewSession[] = [];
  let sessionStartIdx = 0;

  for (let i = 1; i < editedUtterances.length; i++) {
    const prevEdited = editedUtterances[i - 1];
    const currentEdited = editedUtterances[i];

    // Calculate time gap between edits (chronologically)
    const timeGapMs = currentEdited.firstEditTime.getTime() - prevEdited.firstEditTime.getTime();

    // Get utterances in the range between these two positions
    const minPos = Math.min(prevEdited.utteranceIndex, currentEdited.utteranceIndex);
    const maxPos = Math.max(prevEdited.utteranceIndex, currentEdited.utteranceIndex);
    const utterancesBetween = allUtterances.slice(minPos + 1, maxPos + 1);

    // Calculate total audio duration of utterances between edits
    const audioDurationSeconds = utterancesBetween.reduce(
      (sum, u) => sum + getUtteranceDurationSeconds(u),
      0
    );

    // Expected review time = audio duration × speed multiplier
    const expectedReviewTimeMs = audioDurationSeconds * 1000 * REVIEW_TIME_CONFIG.REVIEW_SPEED_MULTIPLIER;

    // Excess time = time beyond what we'd expect for reviewing the utterances
    const excessTimeMs = timeGapMs - expectedReviewTimeMs;
    const maxExcessMs = REVIEW_TIME_CONFIG.MAX_EXCESS_TIME_MINUTES * 60 * 1000;

    // If excess time is too large, end current session and start new one
    if (excessTimeMs >= maxExcessMs || timeGapMs < 0) {
      // Save the completed session
      const session = buildSession(editedUtterances, sessionStartIdx, i - 1, reviewerId);
      sessions.push(session);

      // Start new session
      sessionStartIdx = i;
    }
  }

  // Add the final session
  const lastSession = buildSession(
    editedUtterances,
    sessionStartIdx,
    editedUtterances.length - 1,
    reviewerId
  );
  sessions.push(lastSession);

  // Calculate total time across all sessions
  const totalTimeMs = sessions.reduce((sum, session) => sum + session.durationMs, 0);

  return { totalTimeMs, sessions };
}

/**
 * Calculate unified review sessions across all reviewers
 * Returns all sessions merged chronologically with reviewer identification
 */
function calculateUnifiedReviewSessions(
  allReviewers: ReviewerInfo[],
  primaryReviewerId: string | null,
  allUtterances: UtteranceWithEdits[]
): UnifiedReviewSession[] {
  const allSessions: UnifiedReviewSession[] = [];

  // Calculate sessions for each reviewer
  for (const reviewer of allReviewers) {
    const { sessions } = calculateReviewTime(reviewer.userId, allUtterances);

    // Convert to UnifiedReviewSession with primary reviewer flag
    for (const session of sessions) {
      allSessions.push({
        ...session,
        isPrimaryReviewer: reviewer.userId === primaryReviewerId,
      });
    }
  }

  // Sort all sessions chronologically
  allSessions.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

  return allSessions;
}

/**
 * Calculate session data from loaded utterances with edits
 * Used only for detail view when full session breakdown is needed
 * 
 * @param allUtterances - Utterances with nested edits (sorted by timestamp)
 * @param reviewers - List of reviewers with edit counts
 * @param primaryReviewerId - ID of primary reviewer (most edits)
 * @returns Session calculations (times, sessions, efficiency)
 */
function calculateSessionData(
  allUtterances: UtteranceWithEdits[],
  reviewers: ReviewerInfo[],
  primaryReviewerId: string | null,
  meetingDurationMs: number
): {
  estimatedReviewTimeMs: number;
  reviewSessions: number;
  unifiedReviewSessions: UnifiedReviewSession[];
  totalReviewTimeMs: number;
  totalReviewEfficiency: number | null;
  reviewEfficiency: number | null;
} {
  // Calculate unified review sessions across all reviewers
  const unifiedReviewSessions = calculateUnifiedReviewSessions(
    reviewers,
    primaryReviewerId,
    allUtterances
  );

  // Derive primary reviewer stats from unified sessions
  const primaryReviewerSessions = unifiedReviewSessions.filter(
    s => s.isPrimaryReviewer
  );
  const estimatedReviewTimeMs = primaryReviewerSessions.reduce(
    (sum, session) => sum + session.durationMs,
    0
  );
  const reviewSessions = primaryReviewerSessions.length;

  // Calculate total review time from all reviewers
  const totalReviewTimeMs = unifiedReviewSessions.reduce(
    (sum, session) => sum + session.durationMs,
    0
  );

  // Calculate review efficiency
  const reviewEfficiency = meetingDurationMs > 0 && estimatedReviewTimeMs > 0
    ? estimatedReviewTimeMs / meetingDurationMs
    : null;

  const totalReviewEfficiency = meetingDurationMs > 0 && totalReviewTimeMs > 0
    ? totalReviewTimeMs / meetingDurationMs
    : null;

  return {
    estimatedReviewTimeMs,
    reviewSessions,
    unifiedReviewSessions,
    totalReviewTimeMs,
    totalReviewEfficiency,
    reviewEfficiency,
  };
}

// ============================================================================
// REVIEW FILTERING SYSTEM
// ============================================================================
//
// This section implements a two-stage filtering system for review data:
//
// STAGE 1: DATABASE FILTERING (Prisma WHERE conditions)
//   - Reduces dataset before fetching from database
//   - Filters by task status (transcribe, humanReview) and date
//   - More efficient: Less data transferred and processed
//
// STAGE 2: JAVASCRIPT FILTERING (after fetch)
//   - Calculates detailed review progress for each meeting
//   - Applies the reviewer filter: matches the ASSIGNED reviewer, else the
//     PRIMARY reviewer (most edits), not just any contributor
//   - Excludes meetings that don't meet final criteria
//
// FILTER OPTIONS:
//   show: 'needsAttention' (default) - Has transcribe, no humanReview
//         'all' - Has transcribe (any humanReview status)
//         'completed' - Has both transcribe AND humanReview
//   
//   reviewerId: Filter to show only meetings where specified user is the
//               assigned reviewer, or the primary reviewer if nobody is assigned
//
// ============================================================================

/**
 * Filter options for getReviewQueue, and for getMeetingsNeedingReview, which
 * passes them on
 */
export interface ReviewFilterOptions {
  show?: 'needsAttention' | 'all' | 'completed';
  reviewerId?: string;
  last30Days?: boolean;
}

// ============================================================================
// FILTER HELPER FUNCTIONS
// ============================================================================

/**
 * Build database where conditions for review status filtering
 */
function buildStatusWhereConditions(show: ReviewFilterOptions['show']): Prisma.CouncilMeetingWhereInput {
  const hasTranscribe = {
    taskStatuses: {
      some: {
        type: 'transcribe' as const,
        status: 'succeeded' as const
      }
    }
  };

  const hasHumanReview = {
    taskStatuses: {
      some: {
        type: 'humanReview' as const,
        status: 'succeeded' as const
      }
    }
  };

  switch (show) {
    case 'needsAttention':
      // Has transcribe but NOT humanReview
      return {
        AND: [
          hasTranscribe,
          { NOT: hasHumanReview }
        ]
      };

    case 'completed':
      // Has both transcribe AND humanReview
      return {
        AND: [
          hasTranscribe,
          hasHumanReview
        ]
      };

    case 'all':
    default:
      // Just needs transcribe (includes all statuses)
      return hasTranscribe;
  }
}

/**
 * The meetings of the review queue: the transcribed meetings of a customer
 * city, in the status and the window asked for. The list and the counts of
 * the /admin widget read this one where, so the widget counts the meetings
 * that the list it links to shows. A meeting whose pipeline runs unattended
 * has no review step: its transcript goes out under the unreviewed banner
 * (#829), so it never leaves the queue and is not in it.
 */
function reviewQueueWhere(show: ReviewFilterOptions['show'], last30Days: boolean, realms: Realm[] | null): Prisma.CouncilMeetingWhereInput {
  return {
    AND: [
      { city: reviewCityWhere(realms) },
      { NOT: unattendedMeetingWhere },
      buildStatusWhereConditions(show),
      buildDateFilter(last30Days),
    ],
  };
}


/**
 * Count how many of the given meetings have at least one user transcript edit.
 *
 * Candidate-first (issue #560): the caller supplies a small candidate list,
 * and each candidate is probed through the UtteranceEdit(utteranceId) index.
 * The LATERAL ... LIMIT 1 probe cannot be flattened into a join, so the
 * planner cannot fall back to the whole-table parallel hash shape that
 * exhausts shared memory at production scale — a plain EXISTS keeps that
 * shape in the plan search space, held off only by a cost margin.
 */
async function countMeetingsWithUserEdits(meetings: MeetingId[]): Promise<number> {
  if (meetings.length === 0) return 0;

  const meetingPairs = Prisma.join(
    meetings.map((m) => Prisma.sql`(${m.cityId}::text, ${m.meetingId}::text)`)
  );

  const [row] = await prisma.$queryRaw<[{ count: number }]>`
    WITH candidates("cityId","meetingId") AS (VALUES ${meetingPairs})
    SELECT count(*)::int AS "count"
    FROM candidates c
    JOIN LATERAL (
      SELECT 1
      FROM "SpeakerSegment" ss
      JOIN "Utterance" u ON u."speakerSegmentId" = ss.id
      JOIN "UtteranceEdit" ue ON ue."utteranceId" = u.id
      WHERE ss."cityId" = c."cityId"
        AND ss."meetingId" = c."meetingId"
        AND ue."editedBy" = 'user'
      LIMIT 1
    ) hit ON true
  `;

  return row.count;
}

/**
 * Get aggregated stats for a meeting without loading full nested data
 * Used for efficient list views
 */
async function getAggregatedMeetingStats(
  meeting: MeetingId
): Promise<AggregatedMeetingStats> {
  const map = await getAggregatedMeetingStatsBatch([meeting]);
  return map.get(getMeetingMapKey(meeting)) ?? getEmptyAggregatedMeetingStats();
}

type AggregatedMeetingStats = Omit<
  ReviewListItem,
  | 'meetingId' | 'cityId' | 'cityName' | 'siteUrl' | 'administrativeBodyName' | 'meetingName' | 'meetingDate' | 'status'
  | 'assignedReviewer' | 'transcribedAt' | 'reviewWaitMs' | 'reviewedAt' | 'deadlineLeftMs'
>;

function getMeetingMapKey(meeting: MeetingId): string {
  return `${meeting.cityId}:${meeting.meetingId}`;
}

function getEmptyAggregatedMeetingStats(): AggregatedMeetingStats {
  return {
    totalUtterances: 0,
    reviewedUtterances: 0,
    userEditedUtterances: 0,
    taskEditedUtterances: 0,
    progressPercentage: 0,
    reviewers: [],
    primaryReviewer: null,
    firstEditAt: null,
    lastEditAt: null,
    meetingDurationMs: 0,
    leftToReviewMs: 0,
    transcriptSent: false,
  };
}

async function getAggregatedMeetingStatsBatch(
  meetings: MeetingId[]
): Promise<Map<string, AggregatedMeetingStats>> {
  const statsByMeeting = new Map<string, AggregatedMeetingStats>();

  if (meetings.length === 0) return statsByMeeting;

  // Initialize defaults so missing rows still return valid stats.
  for (const meeting of meetings) {
    statsByMeeting.set(getMeetingMapKey(meeting), getEmptyAggregatedMeetingStats());
  }

  const meetingPairs = Prisma.join(
    meetings.map((m) => Prisma.sql`(${m.cityId}::text, ${m.meetingId}::text)`)
  );

  const [meetingAggRows, reviewerRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        cityId: string;
        meetingId: string;
        totalUtterances: bigint;
        reviewedUtterances: bigint;
        userEditedUtterances: bigint;
        taskEditedUtterances: bigint;
        firstEditAt: Date | null;
        lastEditAt: Date | null;
        minStartTimestamp: number | null;
        maxEndTimestamp: number | null;
        reviewedUntilTimestamp: number | null;
      }>
    >`
      WITH meeting_pairs("cityId","meetingId") AS (VALUES ${meetingPairs}),
      utterances AS (
        SELECT
          ss."cityId" AS "cityId",
          ss."meetingId" AS "meetingId",
          u.id AS "utteranceId",
          u."startTimestamp" AS "startTimestamp",
          u."endTimestamp" AS "endTimestamp"
        FROM meeting_pairs mp
        LEFT JOIN "SpeakerSegment" ss
          ON ss."cityId" = mp."cityId" AND ss."meetingId" = mp."meetingId"
        LEFT JOIN "Utterance" u
          ON u."speakerSegmentId" = ss.id
      ),
      last_user_edit AS (
        SELECT
          ss."cityId" AS "cityId",
          ss."meetingId" AS "meetingId",
          MAX(u."startTimestamp") AS "lastTs"
        FROM meeting_pairs mp
        JOIN "SpeakerSegment" ss
          ON ss."cityId" = mp."cityId" AND ss."meetingId" = mp."meetingId"
        JOIN "Utterance" u ON u."speakerSegmentId" = ss.id
        JOIN "UtteranceEdit" ue ON ue."utteranceId" = u.id
        WHERE ue."editedBy" = 'user'
        GROUP BY ss."cityId", ss."meetingId"
      ),
      edit_distinct AS (
        SELECT
          ss."cityId" AS "cityId",
          ss."meetingId" AS "meetingId",
          COUNT(DISTINCT CASE WHEN ue."editedBy" = 'user' THEN ue."utteranceId" END)::bigint AS "userEditedUtterances",
          COUNT(DISTINCT CASE WHEN ue."editedBy" = 'task' THEN ue."utteranceId" END)::bigint AS "taskEditedUtterances",
          MIN(CASE WHEN ue."editedBy" = 'user' THEN ue."createdAt" END) AS "firstEditAt",
          MAX(CASE WHEN ue."editedBy" = 'user' THEN ue."createdAt" END) AS "lastEditAt"
        FROM meeting_pairs mp
        JOIN "SpeakerSegment" ss
          ON ss."cityId" = mp."cityId" AND ss."meetingId" = mp."meetingId"
        JOIN "Utterance" u ON u."speakerSegmentId" = ss.id
        JOIN "UtteranceEdit" ue ON ue."utteranceId" = u.id
        WHERE ue."editedBy" IN ('user', 'task')
        GROUP BY ss."cityId", ss."meetingId"
      )
      SELECT
        mp."cityId" AS "cityId",
        mp."meetingId" AS "meetingId",
        COALESCE(COUNT(u."utteranceId"), 0)::bigint AS "totalUtterances",
        COALESCE(
          COUNT(u."utteranceId") FILTER (
            WHERE l."lastTs" IS NOT NULL AND u."startTimestamp" <= l."lastTs"
          ),
          0
        )::bigint AS "reviewedUtterances",
        COALESCE(ed."userEditedUtterances", 0)::bigint AS "userEditedUtterances",
        COALESCE(ed."taskEditedUtterances", 0)::bigint AS "taskEditedUtterances",
        ed."firstEditAt" AS "firstEditAt",
        ed."lastEditAt" AS "lastEditAt",
        MIN(u."startTimestamp") AS "minStartTimestamp",
        MAX(u."endTimestamp") AS "maxEndTimestamp",
        MAX(u."endTimestamp") FILTER (
          WHERE u."startTimestamp" <= l."lastTs"
        ) AS "reviewedUntilTimestamp"
      FROM meeting_pairs mp
      LEFT JOIN utterances u
        ON u."cityId" = mp."cityId" AND u."meetingId" = mp."meetingId"
      LEFT JOIN last_user_edit l
        ON l."cityId" = mp."cityId" AND l."meetingId" = mp."meetingId"
      LEFT JOIN edit_distinct ed
        ON ed."cityId" = mp."cityId" AND ed."meetingId" = mp."meetingId"
      GROUP BY
        mp."cityId",
        mp."meetingId",
        l."lastTs",
        ed."userEditedUtterances",
        ed."taskEditedUtterances",
        ed."firstEditAt",
        ed."lastEditAt"
    `,

    prisma.$queryRaw<
      Array<{
        cityId: string;
        meetingId: string;
        userId: string;
        userName: string | null;
        userEmail: string;
        editCount: bigint;
      }>
    >`
      WITH meeting_pairs("cityId","meetingId") AS (VALUES ${meetingPairs})
      SELECT
        ss."cityId" AS "cityId",
        ss."meetingId" AS "meetingId",
        usr.id AS "userId",
        usr.name AS "userName",
        usr.email AS "userEmail",
        COUNT(*)::bigint AS "editCount"
      FROM meeting_pairs mp
      JOIN "SpeakerSegment" ss
        ON ss."cityId" = mp."cityId" AND ss."meetingId" = mp."meetingId"
      JOIN "Utterance" u ON u."speakerSegmentId" = ss.id
      JOIN "UtteranceEdit" ue ON ue."utteranceId" = u.id
      JOIN "User" usr ON usr.id = ue."userId"
      WHERE ue."editedBy" = 'user'
      GROUP BY ss."cityId", ss."meetingId", usr.id, usr.name, usr.email
      ORDER BY ss."cityId", ss."meetingId", "editCount" DESC
    `,
  ]);

  for (const row of meetingAggRows) {
    const key = getMeetingMapKey({ cityId: row.cityId, meetingId: row.meetingId });
    const existing = statsByMeeting.get(key) ?? getEmptyAggregatedMeetingStats();

    const totalUtterances = Number(row.totalUtterances);
    const reviewedUtterances = Number(row.reviewedUtterances);

    const meetingDurationMs =
      row.minStartTimestamp !== null && row.maxEndTimestamp !== null
        ? (row.maxEndTimestamp - row.minStartTimestamp) * 1000
        : 0;

    const leftToReviewMs =
      row.maxEndTimestamp !== null && row.reviewedUntilTimestamp !== null
        ? (row.maxEndTimestamp - row.reviewedUntilTimestamp) * 1000
        : meetingDurationMs;

    const progressPercentage =
      totalUtterances > 0 ? Math.round((reviewedUtterances / totalUtterances) * 100) : 0;

    statsByMeeting.set(key, {
      ...existing,
      totalUtterances,
      reviewedUtterances,
      userEditedUtterances: Number(row.userEditedUtterances),
      taskEditedUtterances: Number(row.taskEditedUtterances),
      firstEditAt: row.firstEditAt,
      lastEditAt: row.lastEditAt,
      meetingDurationMs,
      leftToReviewMs,
      progressPercentage,
    });
  }

  const reviewersByMeeting = new Map<string, ReviewerInfo[]>();
  for (const row of reviewerRows) {
    const key = getMeetingMapKey({ cityId: row.cityId, meetingId: row.meetingId });
    const list = reviewersByMeeting.get(key) ?? [];
    list.push({
      userId: row.userId,
      userName: row.userName,
      userEmail: row.userEmail,
      editCount: Number(row.editCount),
    });
    reviewersByMeeting.set(key, list);
  }

  for (const [key, reviewers] of reviewersByMeeting.entries()) {
    const existing = statsByMeeting.get(key) ?? getEmptyAggregatedMeetingStats();
    statsByMeeting.set(key, {
      ...existing,
      reviewers,
      primaryReviewer: reviewers.length > 0 ? reviewers[0] : null,
    });
  }

  return statsByMeeting;
}

/** The review list of the viewer: getReviewQueue over the realms that they administer. */
export async function getMeetingsNeedingReview(filters: ReviewFilterOptions = {}): Promise<ReviewListItem[]> {
  return getReviewQueue(filters, await getAdminRealms());
}

/**
 * Get meetings for review with optional filters
 * Optimized for list views - uses aggregations, no session detection
 *
 * It checks no right: the caller passes the realms (null: every realm). A
 * page calls getMeetingsNeedingReview. A cron has no viewer and calls this.
 */
export async function getReviewQueue(filters: ReviewFilterOptions, realms: Realm[] | null): Promise<ReviewListItem[]> {
  const { show = 'needsAttention', reviewerId, last30Days = false } = filters;

  // The reviewerId filter is applied after aggregation (primary-reviewer
  // check below). The deleted DB prefilter cost more than the aggregate it
  // narrowed (measured 5.4s against 2.3s at 300 candidates on
  // production-scale data): its nested-relation shape is the one issue
  // #560 removed. Restoring it is a loss at any candidate count.

  // Fetch meetings from database (lightweight - no nested data)
  const meetings = await prisma.councilMeeting.findMany({
    where: reviewQueueWhere(show, last30Days, realms),
    include: includePattern.reviewListItem(),
    orderBy: {
      dateTime: 'desc'
    }
  });

  // Note: DB filtering already ensures the correct transcribe/humanReview constraints
  // based on `show`. We only inspect taskStatuses here to determine `completed` vs not
  // for `show === 'all'`.
  const meetingIds: MeetingId[] = meetings.map((m) => ({ cityId: m.cityId, meetingId: m.id }));
  const statsByMeeting = await getAggregatedMeetingStatsBatch(meetingIds);

  const now = new Date();
  const items: ReviewListItem[] = [];
  for (const m of meetings) {
    const stats = statsByMeeting.get(getMeetingMapKey({ cityId: m.cityId, meetingId: m.id })) ?? getEmptyAggregatedMeetingStats();
    const assignedReviewer = m.meetingReviewer?.user ?? null;

    // The filter matches the reviewer that the table shows.
    if (reviewerId && shownReviewer({ assignedReviewer, primaryReviewer: stats.primaryReviewer })?.id !== reviewerId) {
      continue;
    }

    const hasTranscribe = hasSucceededTask(m.taskStatuses, 'transcribe');

    // Skip meetings without transcribe (shouldn't happen due to DB filter, but safety check)
    if (!hasTranscribe) {
      continue;
    }

    const hasHumanReview = hasSucceededTask(m.taskStatuses, 'humanReview');
    const hasTranscriptSent = m.documentSends.length > 0;
    const status = determineReviewStatus(hasTranscribe, hasHumanReview, stats.reviewedUtterances);
    const wait = getReviewWait(m.taskStatuses, now);

    items.push({
      meetingId: m.id,
      cityId: m.cityId,
      cityName: m.city.name,
      siteUrl: realmBaseUrl(m.city.realm),
      administrativeBodyName: m.administrativeBody?.name ?? null,
      // The table shows the body and the date in their own lines.
      meetingName: meetingDisplayName(m, 'el', m.city.timezone),
      meetingDate: m.dateTime,
      status,
      ...stats,
      leftToReviewMs: status === 'completed' ? 0 : stats.leftToReviewMs,
      assignedReviewer,
      ...wait,
      deadlineLeftMs: wait.reviewWaitMs === null ? null : REVIEW_DEADLINE_MS - wait.reviewWaitMs,
      transcriptSent: hasTranscriptSent,
    });
  }

  return items;
}

/**
 * Get high-level review statistics
 */
export async function getReviewStats(): Promise<ReviewStats> {
  const realms = await getAdminRealms();
  // Candidate-first (issue #560): pick the needs-attention meetings via the
  // small, indexed TaskStatus relation, then split them by presence of user
  // edits with an indexed probe per candidate. Expressing that split as
  // nested relation filters on CouncilMeeting made Postgres anti-join the
  // full Utterance/UtteranceEdit tables on every /admin visit.
  //
  // The counts cover the all-time backlog of past meetings: a meeting only
  // leaves the set when its humanReview succeeds, and future meetings are
  // excluded because they cannot need review yet. The widget states the
  // window and links the list with last30Days=false to show the same set.
  const candidates = await prisma.councilMeeting.findMany({
    where: reviewQueueWhere('needsAttention', false, realms),
    select: { cityId: true, id: true },
  });

  const meetingIds: MeetingId[] = candidates.map((m) => ({ cityId: m.cityId, meetingId: m.id }));
  const inProgress = await countMeetingsWithUserEdits(meetingIds);
  const needsReview = meetingIds.length - inProgress;

  // Get completed reviews
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - now.getDay()); // Start of this week (Sunday)
  startOfWeek.setHours(0, 0, 0, 0);

  const completedReviews = await prisma.taskStatus.findMany({
    where: {
      type: 'humanReview',
      status: 'succeeded',
      councilMeeting: { city: reviewCityWhere(realms) },
      createdAt: {
        gte: startOfWeek
      }
    },
    // Guard, not an optimization: humanReview payloads are ~30 bytes today,
    // but a full-row read here puts #303 back on /admin the day the task
    // grows a real payload.
    select: { createdAt: true }
  });

  const completedToday = completedReviews.filter(
    t => t.createdAt >= startOfToday
  ).length;

  const completedThisWeek = completedReviews.length;

  return {
    needsReview,
    inProgress,
    completedToday,
    completedThisWeek,
  };
}


/**
 * Get detailed review progress for a specific meeting with session calculations
 * Uses aggregations for basic data + loads utterances only for session calculation
 */
export async function getReviewProgressForMeeting(
  meetingId: MeetingId
): Promise<ReviewDetail | null> {
  await withUserAuthorizedToEdit({ cityId: meetingId.cityId });
  // Get basic meeting info
  const meetingRecord = await prisma.councilMeeting.findUnique({
    where: meetingKey(meetingId.cityId, meetingId.meetingId),
    include: includePattern.meetingWithReviewInfo()
  });

  if (!meetingRecord) {
    return null;
  }

  // Get aggregated stats (same as list view)
  const stats = await getAggregatedMeetingStats(meetingId);

  // Check task statuses
  const hasTranscribe = hasSucceededTask(meetingRecord.taskStatuses, 'transcribe');
  const hasHumanReview = hasSucceededTask(meetingRecord.taskStatuses, 'humanReview');
  const hasTranscriptSent = meetingRecord.documentSends.length > 0;

  if (!hasTranscribe) {
    return null;
  }

  // Determine status
  const status = determineReviewStatus(
    hasTranscribe,
    hasHumanReview,
    stats.reviewedUtterances
  );

  // Load utterances with edits ONLY for session calculation
  const utterancesForSessions = await prisma.utterance.findMany({
    where: whereClause.utterancesByMeeting(meetingId),
    include: includePattern.utterancesForSessions(),
    orderBy: { startTimestamp: 'asc' }
  });

  // Calculate sessions
  const sessionData = calculateSessionData(
    utterancesForSessions,
    stats.reviewers,
    stats.primaryReviewer?.userId ?? null,
    stats.meetingDurationMs
  );

  return {
    // Base meeting info
    meetingId: meetingRecord.id,
    cityId: meetingRecord.cityId,
    cityName: meetingRecord.city.name,
    siteUrl: realmBaseUrl(meetingRecord.city.realm),
    administrativeBodyName: meetingRecord.administrativeBody?.name ?? null,
    meetingName: meetingLabel(meetingRecord, 'el', meetingRecord.city.timezone),
    meetingDate: meetingRecord.dateTime,
    status,
    // Aggregated stats (all ReviewListItem fields)
    totalUtterances: stats.totalUtterances,
    reviewedUtterances: stats.reviewedUtterances,
    userEditedUtterances: stats.userEditedUtterances,
    taskEditedUtterances: stats.taskEditedUtterances,
    progressPercentage: stats.progressPercentage,
    reviewers: stats.reviewers,
    primaryReviewer: stats.primaryReviewer,
    firstEditAt: stats.firstEditAt,
    lastEditAt: stats.lastEditAt,
    meetingDurationMs: stats.meetingDurationMs,
    ...getReviewWait(meetingRecord.taskStatuses, new Date()),
    transcriptSent: hasTranscriptSent,
    // Session data
    ...sessionData,
  };
}

/**
 * Get the people for the reviewer filter. For a superadmin: every superadmin
 * who is a person, who can be assigned before they edit, and every user who
 * has edited a transcript. For a realm admin: the people assigned to a
 * meeting of the viewer's realms and the people who edited one. A reviewer
 * of another realm is not theirs to see.
 */
export async function getReviewers(): Promise<ReviewerUser[]> {
  const realms = await getAdminRealms();
  const inRealms: Prisma.CouncilMeetingWhereInput = realms ? { city: { realm: { in: realms } } } : {};
  const users = await prisma.user.findMany({
    where: {
      OR: [
        realms
          ? { meetingReviewerAssignments: { some: { meeting: inRealms } } }
          : { isSuperAdmin: true, ...peopleOnly },
        {
          utteranceEdits: {
            some: {
              editedBy: 'user',
              ...(realms ? { utterance: { speakerSegment: { meeting: inRealms } } } : {}),
            }
          }
        }
      ]
    },
    select: reviewerUserSelect,
    orderBy: {
      name: 'asc'
    }
  });

  return users;
}

/**
 * Get review stats for a meeting based on the actual reviewers (not current user)
 * Returns stats for the primary reviewer and lists all other reviewers
 * Used when marking a review as complete to show the actual work done
 */
export async function getMeetingReviewStats(meetingId: MeetingId) {
  await withUserAuthorizedToEdit({ cityId: meetingId.cityId });
  // Use the existing calculateReviewProgress which already identifies reviewers
  const progress = await getReviewProgressForMeeting(meetingId);

  if (!progress) {
    throw new Error('Meeting not found');
  }

  if (!progress.primaryReviewer) {
    return {
      hasReviewers: false,
      primaryReviewer: null,
      secondaryReviewers: [],
      editCount: 0,
      estimatedReviewTimeMs: 0,
      unifiedReviewSessions: [],
      totalReviewTimeMs: 0,
      totalReviewEfficiency: 0,
      meetingDurationMs: progress.meetingDurationMs,
      reviewEfficiency: 0,
    };
  }

  // Get secondary reviewers (everyone except primary)
  const secondaryReviewers = progress.reviewers.filter(
    r => r.userId !== progress.primaryReviewer?.userId
  );

  return {
    hasReviewers: true,
    primaryReviewer: progress.primaryReviewer,
    secondaryReviewers,
    editCount: progress.primaryReviewer.editCount,
    totalUtterances: progress.totalUtterances,
    estimatedReviewTimeMs: progress.estimatedReviewTimeMs,
    unifiedReviewSessions: progress.unifiedReviewSessions,
    totalReviewTimeMs: progress.totalReviewTimeMs,
    totalReviewEfficiency: progress.totalReviewEfficiency || 0,
    meetingDurationMs: progress.meetingDurationMs,
    reviewEfficiency: progress.reviewEfficiency || 0,
  };
}


