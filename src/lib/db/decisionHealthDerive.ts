/**
 * Pure derivation logic for the decision-health pages.
 *
 * The data layer fetches typed rows with Prisma and derives every metric here,
 * in plain TypeScript. Each business rule (the unmatched-cause classifier, the
 * decision-number ordering, the orphan gap) exists exactly once, and — like
 * decisionHealthState.ts — this module stays free of Prisma so the rules
 * unit-test without a database.
 */

import type { AdministrativeBodyType } from '@prisma/client';

/** Composite key for a meeting across per-city maps and sets. */
export const meetingKey = (cityId: string, councilMeetingId: string): string =>
    `${cityId}\u0000${councilMeetingId}`;

/** Key of a subject's (meeting, name) slot, for duplicate detection. */
export const subjectNameKey = (cityId: string, councilMeetingId: string, name: string): string =>
    `${cityId}\u0000${councilMeetingId}\u0000${name}`;

/**
 * The calendar date a candidate's `meetingDate` declares. The column stores
 * the document's local date at midnight UTC (see schema), so the UTC calendar
 * date is the declared date — no timezone conversion, unlike meeting
 * `dateTime`, which is a real instant and goes through localCalendarDate.
 */
export const declaredCalendarDate = (meetingDate: Date): string =>
    meetingDate.toISOString().slice(0, 10);

/**
 * A decision reaches Diavgeia days or weeks after the session, so a fresh
 * meeting reads as uncovered whatever the pipeline does. Production data
 * (2026-09-12, 625 meetings of 12 customer cities) gives the lag: 12% coverage
 * under a week, 68% at 8–14 days, 90% by 22–30 days, then a plateau of 85–90%.
 * Below the threshold a low number means "too early", not "a problem".
 */
export const MATURITY_DAYS = 30;

/**
 * True when a meeting is old enough for its coverage to mean something. The
 * future is excluded by the same comparison: agendas are imported ahead of
 * sessions, and an unheld meeting must not count as a gap.
 */
export function isMeasurable(dateTime: Date, now: Date): boolean {
    return dateTime.getTime() <= now.getTime() - MATURITY_DAYS * 86_400_000;
}

/** Why an eligible subject has no decision, by mechanically decidable cause. */
export const UNMATCHED_CAUSES = ['duplicateSubject', 'notProcessed', 'candidatesUnmatched', 'nothingFetched'] as const;
export type UnmatchedCause = (typeof UNMATCHED_CAUSES)[number];

/** Per-meeting candidate facts the unmatched-cause classifier reads. */
export interface MeetingCandidateStats {
    /** Any candidate read at least once ("processed" by the current pipeline). */
    hasReadCandidate: boolean;
    /** Any read, undismissed, unassigned session candidate remains. */
    hasOpenSessionCandidate: boolean;
}

/** True for a document that still waits for a person: no decision holds it, and nobody dismissed it. */
export const isWaitingCandidate = (c: { decisionId: string | null; dismissedAt: Date | null }): boolean =>
    c.decisionId === null && c.dismissedAt === null;

/** Folds candidate rows into the per-meeting stats the classifier needs. */
export function collectMeetingCandidateStats(candidates: Array<{
    cityId: string;
    councilMeetingId: string | null;
    decisionId: string | null;
    dismissedAt: Date | null;
    readStatus: string;
}>): Map<string, MeetingCandidateStats> {
    const stats = new Map<string, MeetingCandidateStats>();
    for (const c of candidates) {
        if (c.councilMeetingId === null) continue;
        const key = meetingKey(c.cityId, c.councilMeetingId);
        let s = stats.get(key);
        if (!s) {
            s = { hasReadCandidate: false, hasOpenSessionCandidate: false };
            stats.set(key, s);
        }
        if (c.readStatus !== 'unread') s.hasReadCandidate = true;
        if (isWaitingCandidate(c) && c.readStatus !== 'unread' && c.readStatus !== 'not_a_decision') {
            s.hasOpenSessionCandidate = true;
        }
    }
    return stats;
}

/**
 * Classifies one unlinked eligible subject by the first cause that applies:
 * duplicate of a linked sibling → meeting not processed by the current
 * pipeline → unassigned session candidates remain (ours) → pool exhausted
 * (probably unpublished). "Processed" means the meeting has at least one read
 * candidate filed to it, which separates reader-era polls from historical
 * ones. The priority order is the semantics — keep it.
 */
export function classifyUnmatchedSubject(
    subject: { cityId: string; councilMeetingId: string; name: string },
    linkedSubjectNameKeys: ReadonlySet<string>,
    stats: MeetingCandidateStats | undefined,
): UnmatchedCause {
    if (linkedSubjectNameKeys.has(subjectNameKey(subject.cityId, subject.councilMeetingId, subject.name))) {
        return 'duplicateSubject';
    }
    if (!stats?.hasReadCandidate) return 'notProcessed';
    if (stats.hasOpenSessionCandidate) return 'candidatesUnmatched';
    return 'nothingFetched';
}

/** Sorts "2" before "10": decision numbers are text but mean integers.
 * Numeric on the digits when both sides have any, nulls and digit-less
 * values last, raw text as the tiebreak. */
export function compareDecisionNumbers(a: string | null, b: string | null): number {
    const ka = decisionNumberValue(a);
    const kb = decisionNumberValue(b);
    if (ka !== null && kb !== null && ka !== kb) return ka - kb;
    if ((ka === null) !== (kb === null)) return ka === null ? 1 : -1;
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
}

function decisionNumberValue(n: string | null): number | null {
    const digits = (n ?? '').replace(/\D+/g, '');
    return digits === '' ? null : Number(digits);
}

/**
 * Whole days between a declared date and the nearest of the city's meetings
 * (any body, any status — including Λογοδοσία and future sessions), or null
 * when the city has no meetings at all. Both sides are calendar dates, so the
 * difference is exact.
 */
export function nearestMeetingGapDays(
    declaredDate: string,
    cityMeetingLocalDates: readonly string[],
): number | null {
    const declared = Date.parse(`${declaredDate}T00:00:00Z`);
    let best: number | null = null;
    for (const local of cityMeetingLocalDates) {
        const gap = Math.abs(Math.round((Date.parse(`${local}T00:00:00Z`) - declared) / 86_400_000));
        if (best === null || gap < best) best = gap;
    }
    return best;
}

/**
 * The coverage measurements of one scope — a city, or one administrative
 * body of a city. Both rows of the overview share this record, so the
 * body rows always sum to the city row.
 */
export interface CoverageMeasures {
    /** Mature meetings with eligible subjects (see isMeasurable). */
    meetings: number;
    /** Of those, meetings with at least one succeeded poll. */
    polledMeetings: number;
    eligibleSubjects: number;
    linkedSubjects: number;
    /** Links whose decision has a reading that states facts: the minutes can take attendance and votes from it. */
    contentLinks: number;
    /** Why eligible subjects have no decision, by mechanically decidable cause. */
    unmatchedTaxonomy: {
        /** The subject's meeting has no read documents: the current pipeline has not processed it. */
        notProcessed: number;
        /** Meeting processed, and unassigned session candidates remain: matching material existed. Ours to explain. */
        candidatesUnmatched: number;
        /** Meeting processed and its candidate pool is exhausted: probably never published. */
        nothingFetched: number;
        /** An identically named subject in the same meeting already holds the decision. Data-quality issue, not a gap. */
        duplicateSubject: number;
    };
}

/**
 * The work queues a meeting scope holds — a city, or one body of a city.
 * Always all-time, whatever the age of the meeting. Orphan documents are not here: they
 * belong to no meeting, so they belong to the city alone.
 */
export interface MeetingQueues {
    /** Documents waiting on a meeting of the scope that matched no subject, unread ones included. */
    unplacedCandidates: number;
    conflicts: number;
    /**
     * Meetings whose most recent poll attempt failed. All-time failure counts are
     * not actionable — a city can carry dozens of old failures and be healthy — so
     * this counts only meetings currently sitting in a failed state.
     */
    failedMeetings: number;
}

export function emptyMeetingQueues(): MeetingQueues {
    return { unplacedCandidates: 0, conflicts: 0, failedMeetings: 0 };
}

export function emptyCoverage(): CoverageMeasures {
    return {
        meetings: 0, polledMeetings: 0, eligibleSubjects: 0, linkedSubjects: 0, contentLinks: 0,
        unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0 },
    };
}

/**
 * The four bands of the coverage bar. The split that matters is `ourGap`
 * against `theirGap`. `ourGap` is work we know is ours. `theirGap` says only
 * that the poll found no act in the Diavgeia units it reads: the municipality
 * may have published none, or published the act in a unit outside the poll
 * scope. A single grey block drew both as the same failure.
 *
 * The four bands always sum to `eligibleSubjects`.
 */
export type CoverageBand =
    /** Linked, with a reading that states facts. */
    | 'read'
    /** Linked, without such a reading: never read, or read before task v4. A poll of the meeting reads it. */
    | 'unread'
    /** Ours: never processed, a fetched document found no subject, or a twin subject holds it. */
    | 'ourGap'
    /** Not found: the poll found no act for the subject in the units it reads. */
    | 'theirGap';

export type CoverageBands = Record<CoverageBand, number>;

/** Bar order, and the order the legend names them in. */
export const COVERAGE_BAND_ORDER: CoverageBand[] = ['read', 'unread', 'ourGap', 'theirGap'];

/** The band each unmatched cause draws in. A new cause does not compile until it has one. */
const CAUSE_BAND: Record<UnmatchedCause, 'ourGap' | 'theirGap'> = {
    notProcessed: 'ourGap',
    candidatesUnmatched: 'ourGap',
    duplicateSubject: 'ourGap',
    nothingFetched: 'theirGap',
};

export function coverageBands(c: CoverageMeasures): CoverageBands {
    const bands = { read: c.contentLinks, unread: c.linkedSubjects - c.contentLinks, ourGap: 0, theirGap: 0 };
    for (const cause of UNMATCHED_CAUSES) bands[CAUSE_BAND[cause]] += c.unmatchedTaxonomy[cause];
    return bands;
}

/** The unmatched causes that draw in a band, read from the map that draws them. */
export function bandCauses(band: CoverageBand): UnmatchedCause[] {
    return UNMATCHED_CAUSES.filter(cause => CAUSE_BAND[cause] === band);
}

/**
 * The subjects of a scope that wait on us: our gap, plus the linked decisions
 * without a reading. The city state, the city order and the worklist all read
 * this one number, so a scope that one calls finished the others do too.
 */
export function ownWork(c: CoverageMeasures): number {
    const bands = coverageBands(c);
    return bands.ourGap + bands.unread;
}

/** One eligible subject as the accumulator sees it: linked (with or without a reading that states facts), or unlinked with its cause. */
export type MeasuredSubject =
    | { linked: true; content: boolean }
    | { linked: false; cause: UnmatchedCause };

/** One meeting after its facts are resolved: measured once, folded into every scope it belongs to. */
export interface MeasuredMeeting {
    polled: boolean;
    subjects: MeasuredSubject[];
}

/** Folds one measured meeting into a coverage record. The single measurement rule. */
export function accumulateMeeting(into: CoverageMeasures, meeting: MeasuredMeeting): void {
    into.meetings += 1;
    if (meeting.polled) into.polledMeetings += 1;
    into.eligibleSubjects += meeting.subjects.length;
    for (const s of meeting.subjects) {
        if (s.linked) {
            into.linkedSubjects += 1;
            if (s.content) into.contentLinks += 1;
        } else {
            into.unmatchedTaxonomy[s.cause] += 1;
        }
    }
}

/**
 * How many mature sessions the recent measure reads. Measured on production
 * (2026-09-12): three sessions can hold as few as 8 subjects and read as noise,
 * eight reach back a median of 71 days and stop being recent. Five give a
 * median of 39 subjects over a median of 52 days, and still separate a broken
 * city (42%) from a healthy one (90% and above).
 */
export const RECENT_SESSIONS = 5;

/**
 * Coverage over the newest `limit` entries of a scope. It answers the question
 * an all-time ratio cannot: a city can hold a healthy record and be failing
 * now. Callers pass mature meetings only — see isMeasurable.
 */
export function recentCoverage(
    entries: Array<{ dateTime: Date; measured: MeasuredMeeting }>,
    limit: number = RECENT_SESSIONS,
): CoverageMeasures {
    const into = emptyCoverage();
    [...entries]
        .sort((a, b) => b.dateTime.getTime() - a.dateTime.getTime())
        .slice(0, limit)
        .forEach(e => accumulateMeeting(into, e.measured));
    return into;
}

/**
 * The worklist is a page a person reads, not an export. Fifty meetings is more
 * than anyone triages in one sitting, and a city that exceeds it has a pipeline
 * problem its own numbers state better than a longer list.
 */
export const MEETING_ROW_CAP = 50;

/** Documents listed under one meeting row before the rest are summarised. */
export const DOCS_PER_MEETING_CAP = 25;

/**
 * Why a meeting has no coverage: it was postponed or cancelled, or it takes
 * no decisions by its kind (a λογοδοσία, an απολογισμός), and is left out of
 * every coverage count; it is younger than MATURITY_DAYS; or it has no
 * eligible subject to measure.
 */
export type UnmeasuredMeeting = 'notCounted' | 'tooFresh' | 'noSubjects';

/**
 * One meeting as the worklist sees it. The coverage bar and the queue counts
 * are different denominators — the bar measures subjects, the queues count
 * documents — so they sit side by side and never sum. A meeting can hold every
 * subject linked and still carry loose documents.
 */
export interface MeetingWork {
    coverage: CoverageMeasures | UnmeasuredMeeting;
    unplaced: number;
    conflicts: number;
    pollFailed: boolean;
}

/** Documents waiting on the meeting. Real work at any age. */
export const meetingQueueSize = (w: MeetingWork): number =>
    w.unplaced + w.conflicts;

/** The meeting's bands, or null while it has no coverage to judge. */
const bandsOf = (w: MeetingWork): CoverageBands | null =>
    typeof w.coverage === 'string' ? null : coverageBands(w.coverage);

/**
 * Whether the worklist shows the meeting. A waiting document or a failed poll
 * always qualifies it: both are work the day they happen. Coverage qualifies it
 * only once the meeting matures, and only for work that is ours: a gap of
 * ours, or a linked decision without a reading, which a poll of the meeting
 * reads. A fresh meeting has published nothing yet, and a subject with no act
 * found in the polled units gives this page nothing to act on.
 */
export function meetingHasWork(w: MeetingWork): boolean {
    const bands = bandsOf(w);
    return meetingQueueSize(w) > 0 || w.pollFailed || (bands !== null && bands.ourGap + bands.unread > 0);
}

/**
 * A failed latest poll first, then waiting documents, then our gap, then the
 * decisions without a reading, then the newest session. A failed poll alone
 * makes the city "blocked", so its meeting is the first row a reader sees.
 * Ranked by its other work, it can fall below MEETING_ROW_CAP in a city with
 * many gaps, and the page then does not show why the city is blocked.
 */
export function compareMeetingWork(
    a: MeetingWork & { sessionDate: string },
    b: MeetingWork & { sessionDate: string },
): number {
    const [bandsA, bandsB] = [bandsOf(a), bandsOf(b)];
    return Number(b.pollFailed) - Number(a.pollFailed)
        || meetingQueueSize(b) - meetingQueueSize(a)
        || (bandsB?.ourGap ?? 0) - (bandsA?.ourGap ?? 0)
        || (bandsB?.unread ?? 0) - (bandsA?.unread ?? 0)
        || b.sessionDate.localeCompare(a.sessionDate);
}

/** Folds many scopes into one coverage record — the hero's totals, and nothing else. */
export function sumCoverage(scopes: CoverageMeasures[]): CoverageMeasures {
    const into = emptyCoverage();
    for (const c of scopes) {
        into.meetings += c.meetings;
        into.polledMeetings += c.polledMeetings;
        into.eligibleSubjects += c.eligibleSubjects;
        into.linkedSubjects += c.linkedSubjects;
        into.contentLinks += c.contentLinks;
        for (const cause of UNMATCHED_CAUSES) into.unmatchedTaxonomy[cause] += c.unmatchedTaxonomy[cause];
    }
    return into;
}

/** Composite key of a body scope; `null` is the city's "no body" bucket. */
export const bodyKey = (cityId: string, bodyId: string | null): string =>
    `${cityId}\u0000${bodyId ?? ''}`;

const BODY_TYPE_ORDER: Record<AdministrativeBodyType, number> = { council: 0, committee: 1, community: 2, youthCouncil: 3 };

/**
 * Councils, then committees, then communities, by Greek name within a type;
 * the "no body" row last. Independent of the counts, so rows never move
 * when the numbers change.
 */
export function compareBodyRows(
    a: { body: { type: AdministrativeBodyType; name: string } | null },
    b: { body: { type: AdministrativeBodyType; name: string } | null },
): number {
    if (a.body === null || b.body === null) return (a.body === null ? 1 : 0) - (b.body === null ? 1 : 0);
    return BODY_TYPE_ORDER[a.body.type] - BODY_TYPE_ORDER[b.body.type]
        || a.body.name.localeCompare(b.body.name, 'el');
}
