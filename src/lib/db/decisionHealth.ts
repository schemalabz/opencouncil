import prisma from './prisma';
import { Prisma, type Realm } from '@prisma/client';
import { localCalendarDate } from '../formatters/time';
import { DECISION_KIND_SELECT, takesNoDecisions } from '@/lib/tasks/pollDecisionsBackoff';
import { takesPlace } from '@/lib/meetingLifecycleRules';
import { versionStatesFacts } from '@/lib/derivation/load';
import { DECISION_ELIGIBLE_SUBJECT_WHERE } from './decisionEligibility';
import { CUSTOMER_CITY_WHERE } from '../cityStatus';
import { findAdaHolders, getConflictingCandidates, type CandidateConflict } from './decisionCandidates';
import { conflictingHolder, type AdaHolder } from './decisionCandidateShape';
import { meetingDocumentQueues } from '@/components/meetings/decisions/candidates';
import { groupOrphanRows, unplaceableKind } from './decisionHealthState';
import type { MissingSessionGroup, UnplaceableKind } from './decisionHealthState';
import {
    accumulateMeeting, bodyKey, classifyUnmatchedSubject, collectMeetingCandidateStats, compareBodyRows,
    compareDecisionNumbers, declaredCalendarDate, emptyCoverage, emptyMeetingQueues, isMeasurable, isWaitingCandidate,
    meetingKey, nearestMeetingGapDays, recentCoverage, subjectNameKey,
    type CoverageMeasures, type MeasuredMeeting, type MeasuredSubject, type MeetingCandidateStats, type MeetingQueues,
    type UnmatchedCause, type UnmeasuredMeeting,
} from './decisionHealthDerive';
import { isSecondaryBody, primaryMeetingWhere } from '@/lib/utils/bodyTier';
import { realmBaseUrl } from '@/lib/utils/realmBaseUrl';
export { cityState, type CityState, type MissingSessionGroup } from './decisionHealthState';

/**
 * Per-city health of the decision pipeline (issue #617 follow-up).
 *
 * Answers the questions the per-meeting decisions page cannot: how much of a
 * city is covered, what the source data looks like, and — for subjects with no
 * decision — whether the cause is ours or the municipality's.
 *
 * The layer is fetch-then-derive: `fetchDecisionFacts` pulls slim typed rows
 * with Prisma (a few thousand rows at production scale, measured 2026-09) and
 * pure functions in decisionHealthDerive.ts compute every metric, so each
 * business rule exists once and unit-tests without a database.
 *
 * Everything here reads normalised columns. `TaskStatus.responseBody` is
 * deliberately untouched: it is an unindexed JSON blob that can approach a
 * megabyte per poll, so it is only ever parsed for a single meeting on demand,
 * never aggregated (issue #303 was a payload-overflow crash of that shape).
 */

/** One administrative body of a city, or (`body: null`) its meetings that carry no body. */
export interface BodyDecisionHealth extends CoverageMeasures, MeetingQueues {
    body: BodyFacts | null;
    /** The same funnel over the scope's last RECENT_SESSIONS mature meetings. */
    recent: CoverageMeasures;
}

export interface CityDecisionHealth extends CoverageMeasures, MeetingQueues {
    cityId: string;
    cityName: string;
    cityNameEn: string;
    realm: Realm;
    /** The base URL of the city's own pages: a city lives on its realm's domain, not on the admin host. */
    siteUrl: string;
    /** False for cities outside the Diavgeia realm — they are out of scope, not failing. */
    inScope: boolean;
    diavgeiaUid: string | null;

    /**
     * The same funnel over the city's last RECENT_SESSIONS mature meetings. An
     * all-time ratio cannot show a city that holds a healthy record and is
     * failing now; this beside it can, with no view to switch.
     */
    recent: CoverageMeasures;

    /**
     * Every administrative body of the city that publishes decisions (not a
     * secondary body), plus a trailing no-body row when
     * the city's meetings without a body have something to show: eligible
     * subjects at any time, or coverage or queue work now. Ordered by
     * compareBodyRows; the rows sum to the city's own coverage and queue fields.
     */
    bodies: BodyDecisionHealth[];

    /** Documents we hold and read but cannot attach to any meeting. */
    unplaceable: Record<UnplaceableKind, number> & { total: number };

    lastPollAt: Date | null;
}

// --- Shared facts fetch (used here and in decisionHealthDetail) ---

const cityFactsSelect = {
    id: true, name: true, name_en: true, realm: true, diavgeiaUid: true, timezone: true,
    administrativeBodies: {
        select: { id: true, name: true, name_en: true, type: true, tier: true, diavgeiaUnitIds: true },
    },
} satisfies Prisma.CitySelect;
type CityFacts = Prisma.CityGetPayload<{ select: typeof cityFactsSelect }>;
type BodyFacts = CityFacts['administrativeBodies'][number];

const meetingFactsSelect = {
    id: true, cityId: true, administrativeBodyId: true, name: true, name_en: true, sessionNumber: true, urgent: true, dateTime: true,
    scheduleStatus: true,
    ...DECISION_KIND_SELECT,
    subjects: {
        where: DECISION_ELIGIBLE_SUBJECT_WHERE,
        select: { id: true, name: true, decision: { select: { id: true, pdfUrl: true } } },
    },
} satisfies Prisma.CouncilMeetingSelect;
type MeetingRow = Prisma.CouncilMeetingGetPayload<{ select: typeof meetingFactsSelect }>;

/**
 * One meeting. `name`, `name_en`, `kind`, `urgent` and `sessionNumber` are
 * the fields that lib/meetingName.ts derives a title from; a reader picks the
 * form and the locale it prints.
 */
export type MeetingFacts = Omit<MeetingRow, 'subjects'> & {
    /** City-local calendar date, computed once with the city's timezone. */
    localDate: string;
    /** The meeting's decision-eligible subjects, with link status. */
    subjects: Array<{ id: string; name: string; linked: boolean }>;
};

const candidateFactsSelect = {
    id: true, cityId: true, councilMeetingId: true, subjectId: true,
    decisionId: true, dismissedAt: true, readStatus: true, meetingDate: true, publishDate: true,
    ada: true, decisionNumber: true, title: true, pdfUrl: true,
} satisfies Prisma.DecisionCandidateSelect;
export type CandidateFacts = Prisma.DecisionCandidateGetPayload<{ select: typeof candidateFactsSelect }>;

const pollFactsSelect = {
    cityId: true, councilMeetingId: true, status: true, createdAt: true,
} satisfies Prisma.TaskStatusSelect;
type PollFacts = Prisma.TaskStatusGetPayload<{ select: typeof pollFactsSelect }>;

const linkedSubjectSelect = {
    subject: { select: { name: true, cityId: true, councilMeetingId: true } },
} satisfies Prisma.DecisionSelect;

export type AdaHolderFacts = Omit<AdaHolder, 'ada'>;

export interface DecisionFacts {
    cities: CityFacts[];
    /** Every meeting of the scope — including Λογοδοσία and future sessions,
     * which the orphan gap search needs; coverage filters them out itself. */
    meetings: MeetingFacts[];
    /** (city, meeting, name) keys of subjects holding a decision document — any subject,
     * eligible or not, so a withdrawn twin still counts as a duplicate. */
    linkedSubjectNameKeys: Set<string>;
    /**
     * Subjects whose decision has a reading that states facts
     * (`readingStatesFacts`): the rule of the minutes, the poll and the MCP.
     * An excerpt alone does not count: the pipeline before task v4 stored one
     * without the reading, and such a decision gives the minutes no attendance
     * and no votes.
     */
    readSubjectIds: Set<string>;
    /** The subject whose decision holds each ΑΔΑ — what makes a waiting document a conflict. */
    subjectByHeldAda: Map<string, AdaHolderFacts>;
    candidates: CandidateFacts[];
    /** Latest poll per meeting (key: meetingKey) — a failed latest poll is queue work. */
    latestPollByMeeting: Map<string, PollFacts>;
    /** Meetings with at least one succeeded poll (key: meetingKey). */
    succeededPollMeetings: Set<string>;
    lastPollAtByCity: Map<string, Date>;
}

/**
 * One slim fetch of everything the health rollups and the city detail derive
 * from. Customer cities only: a demo city's pipeline is nobody's work queue.
 * `realms` limits the cities to the realms the viewer administers (null:
 * every realm). A city outside the Diavgeia register reports `inScope: false`.
 */
export async function fetchDecisionFacts(realms: Realm[] | null, cityId?: string): Promise<DecisionFacts> {
    const cityWhere = { ...(realms ? { realm: { in: realms } } : {}), ...CUSTOMER_CITY_WHERE } satisfies Prisma.CityWhereInput;
    const [cities, meetingRows, linkedRows, readingRows, candidates, polls] = await Promise.all([
        prisma.city.findMany({
            where: { ...cityWhere, ...(cityId ? { id: cityId } : {}) },
            select: cityFactsSelect,
        }),
        prisma.councilMeeting.findMany({
            // A secondary body's meetings take no decisions from Diavgeia, so
            // their subjects are never unlinked and no document belongs there.
            where: { ...(cityId ? { cityId, city: cityWhere } : { city: cityWhere }), ...primaryMeetingWhere },
            select: meetingFactsSelect,
        }),
        prisma.decision.findMany({
            where: { pdfUrl: { not: null }, ...(cityId ? { subject: { cityId } } : {}) },
            select: linkedSubjectSelect,
        }),
        // The reading is a large JSON value. The filter asks for a database NULL
        // only (`IS NOT NULL`), so Postgres reads no value. A JSON `null` value
        // would count as read here; no code path writes one.
        prisma.decision.findMany({
            where: { extraction: { not: Prisma.DbNull }, ...(cityId ? { subject: { cityId } } : {}) },
            select: { subjectId: true, extractorVersion: true },
        }),
        prisma.decisionCandidate.findMany({
            where: cityId ? { cityId } : {},
            select: candidateFactsSelect,
            // The order getUnresolvedCandidatesForMeeting gives the meeting
            // page: routing is first-wins, so both must read the same order.
            orderBy: [{ publishDate: 'asc' }, { ada: 'asc' }],
        }),
        prisma.taskStatus.findMany({
            where: { type: 'pollDecisions', ...(cityId ? { cityId } : {}) },
            select: pollFactsSelect,
        }),
    ]);

    const holders = await findAdaHolders(candidates.filter(isUnplacedQueueCandidate).map(c => c.ada));

    const tzByCity = new Map(cities.map(c => [c.id, c.timezone]));
    const meetings: MeetingFacts[] = meetingRows
        // A cityId outside the realm or not a customer has no timezone entry
        // and yields no rows, matching the city filter of the all-cities path.
        .filter(m => tzByCity.has(m.cityId))
        .map(m => ({
            id: m.id, cityId: m.cityId, administrativeBodyId: m.administrativeBodyId,
            name: m.name, name_en: m.name_en, sessionNumber: m.sessionNumber, urgent: m.urgent,
            kind: m.kind, continuationOf: m.continuationOf, scheduleStatus: m.scheduleStatus, dateTime: m.dateTime,
            localDate: localCalendarDate(m.dateTime, tzByCity.get(m.cityId)!),
            subjects: m.subjects.map(s => ({ id: s.id, name: s.name, linked: s.decision?.pdfUrl != null })),
            administrativeBody: m.administrativeBody,
        }));

    const latestPollByMeeting = new Map<string, PollFacts>();
    const succeededPollMeetings = new Set<string>();
    const lastPollAtByCity = new Map<string, Date>();
    for (const p of polls) {
        const key = meetingKey(p.cityId, p.councilMeetingId);
        const current = latestPollByMeeting.get(key);
        if (!current || p.createdAt > current.createdAt) {
            latestPollByMeeting.set(key, p);
        }
        if (p.status === 'succeeded') succeededPollMeetings.add(key);
        const last = lastPollAtByCity.get(p.cityId);
        if (!last || p.createdAt > last) lastPollAtByCity.set(p.cityId, p.createdAt);
    }

    return {
        cities,
        meetings,
        linkedSubjectNameKeys: new Set(linkedRows.map(r =>
            subjectNameKey(r.subject.cityId, r.subject.councilMeetingId, r.subject.name))),
        readSubjectIds: new Set(readingRows.filter(r => versionStatesFacts(r.extractorVersion)).map(r => r.subjectId)),
        subjectByHeldAda: new Map(holders.map(({ ada, ...holder }) => [ada, holder])),
        candidates,
        latestPollByMeeting,
        succeededPollMeetings,
        lastPollAtByCity,
    };
}

/** True for the candidate rows that form the unplaced work queue of a meeting. */
export const isUnplacedQueueCandidate = (c: CandidateFacts): boolean =>
    c.councilMeetingId !== null && isWaitingCandidate(c) && c.readStatus !== 'not_a_decision';

/** One document waiting on a meeting whose ΑΔΑ another subject's decision already holds. */
export interface MeetingConflictFacts {
    candidate: CandidateFacts;
    /** The subject holding the ΑΔΑ today. */
    holder: AdaHolderFacts;
    /** The claim as the reassign flow takes it, when the candidate names a subject without a document. */
    claim: CandidateConflict | null;
}

/** The documents waiting on one meeting: the conflicts, and every other waiting document. */
export interface MeetingDocuments {
    /** Waiting documents not shown as a conflict: a proposal or a document in the tray. */
    unplaced: CandidateFacts[];
    conflicts: MeetingConflictFacts[];
}

/**
 * The documents waiting on every meeting of the facts, by meetingKey. A
 * meeting with nothing waiting has no entry.
 *
 * Each meeting is routed with meetingDocumentQueues, which states the parity
 * with the meeting's decisions page, over the rows that page loads: every
 * unplaced queue candidate (unread ones included), in the page's publishDate,
 * ΑΔΑ order. The overview counts a proposal as unplaced: the meeting page
 * shows it on its subject's row, and it is still work that waits for a person.
 *
 * The exception to the rule that the two pages cannot disagree: a claim
 * recorded on a document that is already assigned (see
 * getConflictingCandidates). The meeting page cannot show it, because it loads
 * unassigned documents only. Only the overview's reassign flow resolves it, so
 * the overview adds it as a conflict of the claiming subject's meeting. The two
 * pages differ by these claims.
 */
export function deriveMeetingDocuments(
    facts: DecisionFacts, claims: CandidateConflict[],
): Map<string, MeetingDocuments> {
    const claimByCandidate = new Map(claims.map(c => [c.candidateId, c]));
    const waitingByMeeting = new Map<string, CandidateFacts[]>();
    for (const c of facts.candidates) {
        if (!isUnplacedQueueCandidate(c)) continue;
        const key = meetingKey(c.cityId, c.councilMeetingId!);
        const kept = waitingByMeeting.get(key);
        if (kept) kept.push(c);
        else waitingByMeeting.set(key, [c]);
    }

    const byMeeting = new Map<string, MeetingDocuments>();
    const entryOf = (key: string): MeetingDocuments => {
        let entry = byMeeting.get(key);
        if (!entry) byMeeting.set(key, entry = { unplaced: [], conflicts: [] });
        return entry;
    };

    for (const m of facts.meetings) {
        const key = meetingKey(m.cityId, m.id);
        const waiting = waitingByMeeting.get(key);
        if (!waiting) continue;
        const routable = waiting.map(c => ({ ...c, conflict: conflictingHolder(facts.subjectByHeldAda.get(c.ada), c.subjectId) }));
        // The facts hold eligible subjects only. A candidate that suggests a
        // withdrawn or ineligible subject lands in the tray here, as it does on
        // the meeting page, which lists that subject but never as pending.
        const linkedIds = new Set(m.subjects.filter(s => s.linked).map(s => s.id));
        const queues = meetingDocumentQueues(
            routable, m.subjects.map(s => ({ id: s.id, withdrawn: false })), id => linkedIds.has(id));
        const unplaced = [...queues.unplaced, ...queues.proposalBySubject.values()];
        if (unplaced.length === 0 && queues.conflicts.length === 0) continue;
        const entry = entryOf(key);
        entry.unplaced = unplaced;
        entry.conflicts = queues.conflicts.map(({ candidate }) => ({
            candidate, holder: candidate.conflict!,
            claim: claimByCandidate.get(candidate.id) ?? null,
        }));
    }

    const waitingIds = new Set(facts.candidates.filter(isUnplacedQueueCandidate).map(c => c.id));
    const candidateById = new Map(facts.candidates.map(c => [c.id, c]));
    for (const claim of claims) {
        if (waitingIds.has(claim.candidateId)) continue;
        const candidate = candidateById.get(claim.candidateId);
        const holder = claim.existingDecision?.currentSubject;
        if (!candidate || !holder) continue;
        entryOf(meetingKey(claim.claimingSubject.cityId, claim.claimingSubject.councilMeetingId)).conflicts.push({
            candidate, holder: { subjectId: holder.id, subjectName: holder.name, cityId: holder.cityId, councilMeetingId: holder.councilMeetingId }, claim,
        });
    }
    return byMeeting;
}

/**
 * True for read, waiting documents that declare a session we hold no meeting
 * for. A document filed to a meeting that the facts do not hold counts too:
 * the meeting was deleted (the candidate has no foreign key to it), or it
 * belongs to a secondary body. A linked or dismissed document is no work.
 */
export function isReadOrphanCandidate(c: CandidateFacts, meetingKeys: ReadonlySet<string>): boolean {
    const filed = c.councilMeetingId !== null && meetingKeys.has(meetingKey(c.cityId, c.councilMeetingId));
    return !filed && isWaitingCandidate(c) && c.meetingDate !== null
        && c.readStatus !== 'unread' && c.readStatus !== 'not_a_decision';
}

/** The keys of every meeting of the facts, for isReadOrphanCandidate. */
export const meetingKeysOf = (facts: DecisionFacts): Set<string> =>
    new Set(facts.meetings.map(m => meetingKey(m.cityId, m.id)));

/** Classifier plumbing for measureMeeting, which both the overview counts and
 * the meeting rows read, so the two always feed the classifier the same facts. */
function classifyUnmatchedIn(
    facts: DecisionFacts,
    stats: Map<string, MeetingCandidateStats>,
    meeting: MeetingFacts,
    subject: { name: string },
): UnmatchedCause {
    return classifyUnmatchedSubject(
        { cityId: meeting.cityId, councilMeetingId: meeting.id, name: subject.name },
        facts.linkedSubjectNameKeys,
        stats.get(meetingKey(meeting.cityId, meeting.id)),
    );
}

/** Resolves one meeting's facts into the shape the accumulator folds — once per meeting, whatever the scope count. */
export function measureMeeting(
    facts: DecisionFacts, stats: Map<string, MeetingCandidateStats>, m: MeetingFacts,
): MeasuredMeeting {
    return {
        polled: facts.succeededPollMeetings.has(meetingKey(m.cityId, m.id)),
        subjects: m.subjects.map((s): MeasuredSubject => s.linked
            ? { linked: true, content: facts.readSubjectIds.has(s.id) }
            : { linked: false, cause: classifyUnmatchedIn(facts, stats, m, s) }),
    };
}

/**
 * What one meeting contributes to coverage, or why it contributes nothing:
 * the one rule that the city and body folds and the meeting rows all read,
 * so a row can never show a bar for a meeting that the city bar leaves out.
 */
export function meetingMeasurement(
    facts: DecisionFacts, stats: Map<string, MeetingCandidateStats>, m: MeetingFacts, now: Date,
): MeasuredMeeting | UnmeasuredMeeting {
    // A meeting that did not take place, or takes no decisions, has none to cover.
    if (!takesPlace(m) || takesNoDecisions(m)) return 'notCounted';
    if (!isMeasurable(m.dateTime, now)) return 'tooFresh';
    if (m.subjects.length === 0) return 'noSubjects';
    return measureMeeting(facts, stats, m);
}

/**
 * The probable missing sessions of one city: orphan documents grouped by the
 * date their own first page declares. Ordered oldest first; documents within a
 * group by decision number.
 */
export async function getMissingSessionGroups(cityId: string): Promise<MissingSessionGroup[]> {
    return deriveMissingSessionGroups(await fetchDecisionFacts(null, cityId));
}

/**
 * Decision-number continuity showed the 1–3 day gap group are real extra
 * sessions (often emergency ones) missing from our data rather than misread
 * dates, so every gap bucket means "a session we do not have" — the buckets
 * themselves live in groupOrphanRows.
 */
export function deriveMissingSessionGroups(facts: DecisionFacts): MissingSessionGroup[] {
    const meetingDatesByCity = collectMeetingDatesByCity(facts.meetings);
    const meetingKeys = meetingKeysOf(facts);
    const rows = facts.candidates
        .filter(c => isReadOrphanCandidate(c, meetingKeys))
        .map(c => ({
            date: declaredCalendarDate(c.meetingDate!),
            days: nearestMeetingGapDays(declaredCalendarDate(c.meetingDate!), meetingDatesByCity.get(c.cityId) ?? []),
            ada: c.ada, decisionNumber: c.decisionNumber, title: c.title, pdfUrl: c.pdfUrl,
        }))
        .sort((a, b) => a.date.localeCompare(b.date) || compareDecisionNumbers(a.decisionNumber, b.decisionNumber));
    return groupOrphanRows(rows);
}

function collectMeetingDatesByCity(meetings: MeetingFacts[]): Map<string, string[]> {
    const byCity = new Map<string, string[]>();
    for (const m of meetings) {
        let dates = byCity.get(m.cityId);
        if (!dates) byCity.set(m.cityId, dates = []);
        dates.push(m.localDate);
    }
    return byCity;
}

/**
 * Health for every city with eligible subjects, or one city when `cityId` is given.
 * `realms` limits the cities to the realms the viewer administers (null: every
 * realm). Cities outside the Diavgeia register are returned with `inScope: false`
 * so callers can separate "out of scope" from "not started".
 *
 * Coverage reads every meeting mature enough to judge (see MATURITY_DAYS); a
 * meeting younger than that, and every meeting that has not happened yet, is
 * left out, because its decisions are not published yet. Work queues (unplaced,
 * unplaceable, conflicts, failed meetings) count over all time: a rate needs a
 * period, a stock does not. A city holding queue work is always in the result.
 * A city with neither mature eligible meetings nor queue work drops out.
 */
export async function getDecisionHealth(realms: Realm[] | null, cityId?: string): Promise<CityDecisionHealth[]> {
    const now = new Date();
    const [facts, claims] = await Promise.all([
        fetchDecisionFacts(realms, cityId),
        getConflictingCandidates(cityId ? { cityId } : undefined),
    ]);
    const stats = collectMeetingCandidateStats(facts.candidates);
    const meetingDatesByCity = collectMeetingDatesByCity(facts.meetings);

    // The no-body row exists while folding wherever a body-less meeting exists,
    // so every meeting has a row to land in; it is dropped afterwards when it
    // shows nothing (a presentation without eligible subjects is not polled).
    const citiesWithBodylessMeetings = new Set(
        facts.meetings.filter(m => m.administrativeBodyId === null).map(m => m.cityId));
    const citiesWithEligibleBodylessMeetings = new Set(
        facts.meetings.filter(m => m.administrativeBodyId === null && m.subjects.length > 0).map(m => m.cityId));

    const rows = facts.cities.map((city): CityDecisionHealth => ({
        cityId: city.id,
        cityName: city.name,
        cityNameEn: city.name_en,
        realm: city.realm,
        siteUrl: realmBaseUrl(city.realm),
        inScope: city.diavgeiaUid !== null,
        diavgeiaUid: city.diavgeiaUid,
        ...emptyCoverage(),
        ...emptyMeetingQueues(),
        recent: emptyCoverage(),
        bodies: [
            // A secondary body publishes no decisions (#829), so it has no row.
            ...city.administrativeBodies
                .filter(body => !isSecondaryBody(body))
                .map((body): BodyDecisionHealth =>
                    ({ body, ...emptyCoverage(), ...emptyMeetingQueues(), recent: emptyCoverage() })),
            ...(citiesWithBodylessMeetings.has(city.id)
                ? [{ body: null, ...emptyCoverage(), ...emptyMeetingQueues(), recent: emptyCoverage() }]
                : []),
        ].sort(compareBodyRows),
        unplaceable: { sameDayOtherBody: 0, nearbySessionMissing: 0, sessionUnknown: 0, total: 0 },
        lastPollAt: facts.lastPollAtByCity.get(city.id) ?? null,
    }));
    const rowByCity = new Map(rows.map(r => [r.cityId, r]));
    const bodyRowByKey = new Map<string, BodyDecisionHealth>();
    for (const r of rows) {
        for (const b of r.bodies) bodyRowByKey.set(bodyKey(r.cityId, b.body?.id ?? null), b);
    }
    const bodyIdByMeeting = new Map(facts.meetings.map(m => [meetingKey(m.cityId, m.id), m.administrativeBodyId]));
    // The schema does not pin a meeting's body to the meeting's city, so a
    // cross-city reference misses here. Such a meeting counts for the city
    // and for no body; the page must not crash on it.
    const bodyRowOfMeeting = (cityId: string, councilMeetingId: string): BodyDecisionHealth | undefined => {
        const key = meetingKey(cityId, councilMeetingId);
        return bodyIdByMeeting.has(key) ? bodyRowByKey.get(bodyKey(cityId, bodyIdByMeeting.get(key)!)) : undefined;
    };

    // Coverage, link quality and the taxonomy — the mature-meeting measurements,
    // measured once per meeting and folded into the city and its body.
    // Each scope also keeps its measured meetings, so the recent reading comes
    // from the same measurement as the all-time one — the single measurement
    // rule, applied twice. Keyed by the row object itself: a city row and a
    // body row are distinct objects, so no composite key is needed.
    const recentEntries = new Map<CoverageMeasures, Array<{ dateTime: Date; measured: MeasuredMeeting }>>();
    const remember = (scope: CoverageMeasures, entry: { dateTime: Date; measured: MeasuredMeeting }) => {
        const kept = recentEntries.get(scope);
        if (kept) kept.push(entry);
        else recentEntries.set(scope, [entry]);
    };

    for (const m of facts.meetings) {
        const measured = meetingMeasurement(facts, stats, m, now);
        if (typeof measured === 'string') continue;
        const entry = { dateTime: m.dateTime, measured };
        const cityRow = rowByCity.get(m.cityId)!;
        accumulateMeeting(cityRow, measured);
        remember(cityRow, entry);
        const bodyRow = bodyRowOfMeeting(m.cityId, m.id);
        if (bodyRow) {
            accumulateMeeting(bodyRow, measured);
            remember(bodyRow, entry);
        }
    }

    for (const r of rows) {
        r.recent = recentCoverage(recentEntries.get(r) ?? []);
        for (const b of r.bodies) b.recent = recentCoverage(recentEntries.get(b) ?? []);
    }

    // Work queues — always all-time, folded into the city and its body alike.
    // The documents are counted per meeting, by the derivation the city detail
    // lists them with, so a city's count is the sum of its meeting rows.
    const documents = deriveMeetingDocuments(facts, claims);
    for (const m of facts.meetings) {
        const docs = documents.get(meetingKey(m.cityId, m.id));
        if (!docs) continue;
        const row = rowByCity.get(m.cityId);
        if (!row) continue;
        row.unplacedCandidates += docs.unplaced.length;
        row.conflicts += docs.conflicts.length;
        const bodyRow = bodyRowOfMeeting(m.cityId, m.id);
        if (bodyRow) {
            bodyRow.unplacedCandidates += docs.unplaced.length;
            bodyRow.conflicts += docs.conflicts.length;
        }
    }
    for (const latest of facts.latestPollByMeeting.values()) {
        if (latest.status !== 'failed') continue;
        const row = rowByCity.get(latest.cityId);
        if (!row) continue;
        row.failedMeetings += 1;
        const bodyRow = bodyRowOfMeeting(latest.cityId, latest.councilMeetingId);
        if (bodyRow) bodyRow.failedMeetings += 1;
    }
    const meetingKeys = meetingKeysOf(facts);
    for (const c of facts.candidates) {
        const row = rowByCity.get(c.cityId);
        if (!row) continue;
        if (isReadOrphanCandidate(c, meetingKeys)) {
            const days = nearestMeetingGapDays(
                declaredCalendarDate(c.meetingDate!), meetingDatesByCity.get(c.cityId) ?? []);
            row.unplaceable[unplaceableKind(days)] += 1;
            row.unplaceable.total += 1;
        }
    }

    for (const r of rows) {
        r.bodies = r.bodies.filter(b => b.body !== null
            || citiesWithEligibleBodylessMeetings.has(r.cityId)
            || b.meetings > 0 || b.unplacedCandidates > 0 || b.conflicts > 0 || b.failedMeetings > 0);
    }

    // A city with neither mature eligible meetings nor queue work drops out.
    const kept = rows.filter(r =>
        r.eligibleSubjects > 0
        || r.unplacedCandidates > 0
        || r.unplaceable.total > 0
        || r.conflicts > 0
        || r.failedMeetings > 0);

    // Busiest first; queue-only rows (no mature coverage) follow.
    return kept.sort((a, b) =>
        b.eligibleSubjects - a.eligibleSubjects || a.cityId.localeCompare(b.cityId));
}
