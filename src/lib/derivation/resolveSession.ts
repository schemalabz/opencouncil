import type { AttendanceTiming } from '@prisma/client';
import type { DecisionConventions } from '@/lib/decisionConventions';
import { rangeCoversDecision } from './anchors';
import { inTimeOrder, lastChange, openingStatus } from './orderChanges';
import { decisionOrdinal, placeEvents, type PlacedEvent } from './placeEvents';
import type { DerivationInput, DocumentFacts, EventRow, Issue, IssueParams, NameMatch, OrderedSubject, OutForVotes, PerVoteAbsence, RollCallRow, StatedChange } from './types';

/**
 * What the pages of one meeting state together («Rules by body convention» in
 * docs/guides/meeting-minutes.md). Pure: it reads
 * every page with a usable reading and the body's conventions, never a stored
 * roll call or event, so a poll that adds one page cannot remove what earlier
 * pages stated.
 */
export interface ResolvedSession {
    rollCall: RollCallRow[];
    events: EventRow[];
    /** The runs of per-vote absences, and the ids of the events made of them. */
    absences: { runs: OutForVotes[]; eventIds: ReadonlySet<string> };
    issues: Issue[];
    /** Why there is no roll call, when there is none. */
    missing: 'noRollCall' | 'noMajority' | null;
    /**
     * How many usable pages printed a roll call, and how many of those agree
     * with the one the rule picked — the winning group under `majority`, the
     * one page's own under `first-page`. Only the resolver walks every page's
     * roll call to compare them, so a caller that wants this asks it rather
     * than re-grouping the pages itself.
     *
     * `strategy` says which of the two rules the body's conventions select —
     * `first-page` for `per_decision`, `majority` otherwise — so a caller does
     * not copy the resolver's own condition to relabel the same choice.
     */
    rollCallBasis: { pagesAgreeing: number; pagesWithRollCall: number; strategy: 'majority' | 'first-page' };
}

/** `hasExtraction` is `readingStatesFacts` (./load.ts): a v3 reading yields no roll call and no change. */
const usablePages = (documents: DocumentFacts[]) => documents.filter(d => d.hasExtraction);

/**
 * Whether the pages print their own list of who was present for each decision:
 * a per-decision roll call, or ΤΑ ΜΕΛΗ. A body that states ΤΑ ΜΕΛΗ by convention
 * counts only when at least one usable page of this meeting prints the list.
 * Without a list, nothing checks a misread change.
 */
export function pagesCarryOwnList(conventions: DecisionConventions | null, pages: DocumentFacts[]): boolean {
    if (conventions?.presentListMeaning === 'per_decision') return true;
    return conventions?.statesPerDecisionAttendance === true && pages.some(d => d.presentIds !== null);
}
const hasRollCall = (d: DocumentFacts) => (d.rollCallPresentIds?.length ?? 0) + (d.rollCallAbsentIds?.length ?? 0) > 0;
/** A roll call as a set of ids: the reader's order of the names varies from page to page. */
const rollCallKey = (d: DocumentFacts) =>
    `${[...new Set(d.rollCallPresentIds ?? [])].sort().join('|')};${[...new Set(d.rollCallAbsentIds ?? [])].sort().join('|')}`;

/**
 * The opening roll call. Where every page prints the same one (`opening`,
 * `cumulative`, `unknown`), the one more than half of the pages with a roll
 * call print; a tie or a scatter is none. Where each page prints its own state
 * (`per_decision`), the first page's in the derivation's subject order.
 */
export function resolveRollCall(input: Pick<DerivationInput, 'documents' | 'conventions' | 'cityMayorPersonId'>): Pick<ResolvedSession, 'rollCall' | 'issues' | 'missing' | 'rollCallBasis'> {
    const issues: Issue[] = [];
    const strategy: ResolvedSession['rollCallBasis']['strategy'] = input.conventions?.presentListMeaning === 'per_decision' ? 'first-page' : 'majority';
    const withRollCall = usablePages(input.documents).filter(hasRollCall);
    for (const d of withRollCall) {
        const absent = new Set(d.rollCallAbsentIds ?? []);
        for (const personId of new Set(d.rollCallPresentIds ?? [])) {
            if (absent.has(personId)) issues.push({ code: 'PERSON_IN_BOTH_LISTS', subjectId: d.subjectId, decisionId: d.decisionId, personId, source: 'decision', params: {} });
        }
    }
    if (withRollCall.length === 0) return { rollCall: [], issues, missing: 'noRollCall', rollCallBasis: { pagesAgreeing: 0, pagesWithRollCall: 0, strategy } };

    let winners: DocumentFacts[];
    if (strategy === 'first-page') {
        winners = [withRollCall[0]];
    } else {
        const groups = new Map<string, DocumentFacts[]>();
        for (const d of withRollCall) {
            const key = rollCallKey(d);
            groups.set(key, [...(groups.get(key) ?? []), d]);
        }
        const best = [...groups.values()].reduce((x, y) => (y.length > x.length ? y : x));
        if (best.length * 2 <= withRollCall.length) {
            return { rollCall: [], issues, missing: 'noMajority', rollCallBasis: { pagesAgreeing: best.length, pagesWithRollCall: withRollCall.length, strategy } };
        }
        winners = best;
    }

    const status = new Map<string, RollCallRow['status']>();
    for (const personId of winners[0].rollCallPresentIds ?? []) status.set(personId, 'PRESENT');
    // A page that names someone in both lists keeps them absent, as the task did.
    for (const personId of winners[0].rollCallAbsentIds ?? []) status.set(personId, 'ABSENT');

    // The mayor's row, where the lists do not name the mayor: the majority of the
    // winning pages that state the mayor's presence. A tie states none.
    const mayor = input.cityMayorPersonId;
    if (mayor && !status.has(mayor)) {
        const stated = winners.map(d => d.mayorPresent).filter((m): m is boolean => m !== null);
        const present = stated.filter(Boolean).length;
        const absent = stated.length - present;
        if (present !== absent) status.set(mayor, present > absent ? 'PRESENT' : 'ABSENT');
    }
    const rollCall = [...status].map(([personId, s]): RollCallRow => ({ personId, status: s, source: 'decision' }))
        .sort((x, y) => x.personId.localeCompare(y.personId));
    return { rollCall, issues, missing: null, rollCallBasis: { pagesAgreeing: winners.length, pagesWithRollCall: withRollCall.length, strategy } };
}

/**
 * The point a change is pinned to. Timing is not part of it: pages that disagree on
 * timing state one change. A page that states two timings itself states two changes
 * (`resolveEvents`).
 */
const anchorKey = (c: StatedChange) => {
    switch (c.anchorKind) {
        case 'AGENDA_ITEM': return `AI:${c.anchorAgendaItemIndex}:${c.anchorNonAgendaReason ?? ''}`;
        case 'DECISION_NUMBER': return `DN:${c.anchorDecisionNumber}`;
        case 'PHASE': return `PH:${c.anchorPhase}`;
        default: return c.anchorKind;
    }
};

/**
 * The timing most pages give. On a tie a timing wins over none, and `DURING`
 * wins over the others: the conservative reading, the person was out for that
 * item. Otherwise the first timing stated wins, as in the task.
 */
function mostStatedTiming(votes: Map<AttendanceTiming | null, number>): AttendanceTiming | null {
    let best: AttendanceTiming | null = null;
    let bestCount = 0;
    for (const [timing, count] of votes) {
        if (count > bestCount || (count === bestCount && timing !== null && (best === null || timing === 'DURING'))) {
            best = timing;
            bestCount = count;
        }
    }
    return best;
}

/**
 * A change the resolver makes from a per-vote absence: the person and the
 * sentence of the statement `a`, with the anchor given and every other anchor
 * field empty.
 */
const absenceChange = (
    a: PerVoteAbsence, kind: StatedChange['kind'],
    anchor: Pick<StatedChange, 'anchorKind' | 'timing'> & Partial<Pick<StatedChange, 'anchorDecisionNumber' | 'anchorSubjectId'>>,
): StatedChange => ({
    personId: a.personId, kind, anchorAgendaItemIndex: null, anchorNonAgendaReason: null, anchorDecisionNumber: null,
    anchorSubjectId: null, anchorPhase: null, rawText: a.rawText, ...anchor,
});

/** An absence from a page's own decision, on a page whose subject is off the order: a departure before and an arrival after that subject, which the replay reports it cannot place. */
function perPageExpansion(a: PerVoteAbsence, subjectId: string): StatedChange[] {
    const at = (kind: StatedChange['kind'], timing: StatedChange['timing']) => absenceChange(a, kind, { anchorKind: 'SUBJECT', anchorSubjectId: subjectId, timing });
    return [at('DEPARTURE', 'BEFORE'), at('ARRIVAL', 'AFTER')];
}

/**
 * Why a range covers no subject of the order. The meeting holds no subject with
 * a number in the range: the range's decisions are not linked yet (a partial
 * poll), or the page misread the numbers. A range (it has a last decision) gets
 * a `range…` reason, whose message names the whole range: neither its departure
 * nor its arrival is placed.
 */
function rangeNotPlacedReason(subjects: OrderedSubject[], a: PerVoteAbsence): IssueParams['UNPLACEABLE_ANCHOR']['reason'] {
    const isRange = a.decisionNumberTo !== null;
    if (decisionOrdinal(a.decisionNumberFrom) === null || decisionOrdinal(a.decisionNumberTo) === null) return isRange ? 'rangeNumberNoDigits' : 'decisionNumberNoDigits';
    if (!subjects.some(s => decisionOrdinal(s.decisionNumber) !== null)) return isRange ? 'rangeNoDecisionNumbers' : 'noDecisionNumbers';
    return 'rangeNotInMeeting';
}

/**
 * The subjects a range of decisions covers, as indices in the derivation's
 * order: every subject from the first whose decision the range includes to the
 * last, except a subject whose decision number the range does not include. The
 * discussion order can put such a decision between two decisions of the range.
 * A subject between them with no decision number is covered.
 */
function rangeSpan(subjects: OrderedSubject[], a: PerVoteAbsence): number[] {
    const matching = subjects.flatMap((s, i) => (rangeCoversDecision(a, s.decisionNumber) ? [i] : []));
    if (matching.length === 0) return [];
    const first = matching[0], last = matching[matching.length - 1];
    return Array.from({ length: last - first + 1 }, (_, k) => first + k)
        .filter(i => decisionOrdinal(subjects[i].decisionNumber) === null || rangeCoversDecision(a, subjects[i].decisionNumber));
}

/** One page's statement of a per-vote absence, with its position in the walk over the pages. */
interface AbsenceStatement { seq: number; page: DocumentFacts; absence: PerVoteAbsence }

/** The changes pinned to pages, in the order of the first statement of each, and the pages that state each. */
type OwnChange = { seq: number; changes: StatedChange[]; pages: DocumentFacts[] };

/**
 * The per-vote absences of the session, combined by the maintainer's rule (C5).
 * A member out for consecutive subjects in the derivation's order left once,
 * before the first, and came back once, before the first later subject whose
 * page does not state the absence; a run that reaches the last subject has no
 * return. A subject with no usable page states nothing, so it does not end a
 * run: the run ends only at a subject whose usable page leaves the absence out.
 * A range of decisions covers every subject whose decision it includes,
 * so a range is one departure before its first decision and one arrival after
 * its last, and a page that states the absence of one of those decisions again
 * joins the same run. A range states its own end, so a run that reaches the
 * end of a range ends there. A subject with no decision number between two
 * decisions of a range is part of the range. A subject whose decision number
 * the range does not include is not, even where the discussion order puts it
 * between two decisions of the range: its usable page ends the run, and the
 * range starts a new run after it. Each run counts the pages that state it.
 *
 * A range whose last decision is not in the order (its decisions are linked only
 * in part) does not state where the run ends. The run then continues across the
 * subjects with no decision number and no usable page after the range's last
 * numbered subject, and ends at the first subject with a number or a usable page.
 * A range whose first decision is not in the order does not state where the run
 * starts, for the same reason. The run then starts after the last subject before
 * the range's first numbered subject that has a number or a usable page: the
 * subjects between can hold the range's first decisions.
 *
 * A boundary that a range states is anchored at its decision number, when that
 * number places the event where the run starts or ends. Every other boundary is
 * anchored at the subject. A range that covers no numbered subject of the order
 * gives no event: the subjects its decisions belong to are not known, and a
 * decision-number anchor would put the absence on the next numbered subject
 * instead. It raises UNPLACEABLE_ANCHOR once per person and range, and the
 * derivation after its decisions are linked places it. An absence from a page's
 * own decision on a page off the order keeps one departure and one arrival at
 * that subject, so the replay reports the anchor it cannot place.
 */
function perVoteAbsenceChanges(subjects: OrderedSubject[], statements: AbsenceStatement[], withUsablePage: Set<string>): { own: OwnChange[]; issues: Issue[] } {
    const indexOf = new Map(subjects.map((s, i) => [s.id, i]));
    const covering = new Map<string, Map<number, AbsenceStatement[]>>();
    /** Per person, the subjects where a stated range ends. */
    const rangeEnds = new Map<string, Set<number>>();
    /** Per person, the last numbered subject of a range whose last decision is not in the order. */
    const openRangeEnds = new Map<string, Set<number>>();
    /** Per person, the subjects where a stated range starts. */
    const rangeStarts = new Map<string, Set<number>>();
    /** Per person, the first numbered subject of a range whose first decision is not in the order. */
    const openRangeStarts = new Map<string, Set<number>>();
    const out: OwnChange[] = [];
    const issues: Issue[] = [];
    const unplaced = new Map<string, OwnChange>();
    const rangesNotPlaced = new Set<string>();
    const numbered = new Set(subjects.flatMap(s => decisionOrdinal(s.decisionNumber) ?? []));
    for (const st of statements) {
        const { absence: a, page } = st;
        if (a.decisionNumberFrom === null) {
            const own = indexOf.get(page.subjectId);
            if (own === undefined) {
                const key = `${a.personId}|${page.subjectId}`;
                const g = unplaced.get(key);
                if (!g) unplaced.set(key, { seq: st.seq, changes: perPageExpansion(a, page.subjectId), pages: [page] });
                else if (!g.pages.includes(page)) g.pages.push(page);
                continue;
            }
            const byIndex = covering.get(a.personId) ?? new Map<number, AbsenceStatement[]>();
            covering.set(a.personId, byIndex);
            byIndex.set(own, [...(byIndex.get(own) ?? []), st]);
            continue;
        }
        const covered = rangeSpan(subjects, a);
        if (covered.length === 0) {
            const range = a.decisionNumberTo === null || a.decisionNumberTo === a.decisionNumberFrom ? a.decisionNumberFrom : `${a.decisionNumberFrom}–${a.decisionNumberTo}`;
            const key = `${a.personId}|${range}`;
            if (rangesNotPlaced.has(key)) continue;
            rangesNotPlaced.add(key);
            issues.push({
                code: 'UNPLACEABLE_ANCHOR', personId: a.personId, subjectId: page.subjectId, decisionId: page.decisionId, source: 'decision', rawText: a.rawText,
                params: { kind: 'DEPARTURE', reason: rangeNotPlacedReason(subjects, a), detail: range },
            });
            continue;
        }
        const byIndex = covering.get(a.personId) ?? new Map<number, AbsenceStatement[]>();
        covering.set(a.personId, byIndex);
        for (const i of covered) byIndex.set(i, [...(byIndex.get(i) ?? []), st]);
        const from = decisionOrdinal(a.decisionNumberFrom)!, to = decisionOrdinal(a.decisionNumberTo)!;
        const ends = numbered.has(Math.max(from, to)) ? rangeEnds : openRangeEnds;
        ends.set(a.personId, (ends.get(a.personId) ?? new Set()).add(covered[covered.length - 1]));
        const starts = numbered.has(Math.min(from, to)) ? rangeStarts : openRangeStarts;
        starts.set(a.personId, (starts.get(a.personId) ?? new Set()).add(covered[0]));
    }
    out.push(...unplaced.values());

    const firstStated = (sts: AbsenceStatement[]) => sts.reduce((x, y) => (y.seq < x.seq ? y : x));
    /**
     * The range's own boundary, when it takes effect at `effectAt`; else the
     * subject there. The event keeps the sentence of the statement whose anchor it uses.
     */
    const boundary = (kind: StatedChange['kind'], sts: AbsenceStatement[], effectAt: number): StatedChange => {
        const ordered = [...sts].sort((x, y) => x.seq - y.seq);
        for (const { absence: a } of ordered) {
            if (a.decisionNumberFrom === null) continue;
            const stated = kind === 'DEPARTURE'
                ? absenceChange(a, kind, { anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: a.decisionNumberFrom, timing: 'BEFORE' })
                : absenceChange(a, kind, { anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: a.decisionNumberTo, timing: 'AFTER' });
            // «After 32» with no decision 32 in the order takes effect before some other decision: the subject says which.
            if (kind === 'ARRIVAL' && !numbered.has(decisionOrdinal(a.decisionNumberTo) ?? -1)) continue;
            if (placeEvents(subjects, [stated]).placed[0]?.effectAt === effectAt) return stated;
        }
        return absenceChange(ordered[0].absence, kind, { anchorKind: 'SUBJECT', anchorSubjectId: subjects[effectAt].id, timing: 'BEFORE' });
    };
    /** The first subject after `from` with a usable page (or, with `numberEnds`, a decision number), or `subjects.length` when there is none. */
    const nextWithPage = (from: number, numberEnds = false) => {
        let j = from + 1;
        while (j < subjects.length && !withUsablePage.has(subjects[j].id) && !(numberEnds && decisionOrdinal(subjects[j].decisionNumber) !== null)) j++;
        return j;
    };
    /** The subject after the last subject before `from` with a usable page or a decision number, or 0 when there is none. */
    const afterPreviousWithPageOrNumber = (from: number) => {
        let j = from - 1;
        while (j >= 0 && !withUsablePage.has(subjects[j].id) && decisionOrdinal(subjects[j].decisionNumber) === null) j--;
        return j + 1;
    };
    for (const [personId, byIndex] of covering) {
        const indices = [...byIndex.keys()].sort((x, y) => x - y);
        const ends = rangeEnds.get(personId) ?? new Set<number>();
        const openEnds = openRangeEnds.get(personId) ?? new Set<number>();
        const starts = rangeStarts.get(personId) ?? new Set<number>();
        const openStarts = openRangeStarts.get(personId) ?? new Set<number>();
        /** Where the run that ends its covered subjects at `last` stops: the subject its arrival takes effect at. */
        const stop = (last: number) => (ends.has(last) ? last + 1 : nextWithPage(last, openEnds.has(last)));
        /** Where the run that starts its covered subjects at `first` begins: the subject its departure takes effect at. */
        const begin = (first: number) => (!starts.has(first) && openStarts.has(first) ? afterPreviousWithPageOrNumber(first) : first);
        let start = 0;
        for (let k = 0; k < indices.length; k++) {
            // The next covered subject joins the run when the run has not stopped before that subject's run begins.
            if (k + 1 < indices.length && stop(indices[k]) >= begin(indices[k + 1])) continue;
            const first = indices[start], last = indices[k];
            start = k + 1;
            const run = indices.filter(i => i >= first && i <= last).flatMap(i => byIndex.get(i)!);
            const pages = [...new Set([...run].sort((x, y) => x.seq - y.seq).map(st => st.page))];
            const changes = [boundary('DEPARTURE', byIndex.get(first)!, begin(first))];
            const back = stop(last);
            if (back < subjects.length) changes.push(boundary('ARRIVAL', byIndex.get(last)!, back));
            out.push({ seq: firstStated(run).seq, changes, pages });
        }
    }
    return { own: out, issues };
}

/**
 * The session's arrivals and departures. A change pinned to a page's own
 * decision always counts, and so does a per-vote absence, combined across the
 * pages (`perVoteAbsenceChanges`). A change pinned elsewhere counts where the pages carry
 * their own list (`pagesCarryOwnList`: those lists then show whether it happened,
 * and the replay reports a list that contradicts it) and, in every other body,
 * when more than half of the pages state it. Those bodies repeat the session on
 * every page, so a change most pages leave out is probably a misread: it is
 * reported, not applied. A page that states one change twice counts once.
 *
 * Order is part of the result: the replay settles a contradiction between two
 * points at one subject with "first wins". Session changes come in the order of the first page that states them,
 * then the changes pinned to pages and the per-vote absences, in the order of
 * their first statement in page order. Ids are deterministic so the minutes,
 * which read the stored events ordered by `createdAt, id`, see this order.
 */
export function resolveEvents(input: Pick<DerivationInput, 'cityId' | 'meetingId' | 'documents' | 'conventions' | 'subjects'>): Pick<ResolvedSession, 'events' | 'issues'> & { fromAbsences: Set<string> } {
    const pages = usablePages(input.documents);
    const total = pages.length;
    const everyStatedChangeCounts = pagesCarryOwnList(input.conventions, pages);
    const pointKey = (c: StatedChange) => `${c.personId}|${c.kind}|${anchorKey(c)}`;
    /** The points where one page states two timings: a member who arrived before item 3, left during it and came back after it. */
    const twoTimings = new Set<string>();
    for (const d of pages) {
        const timingOf = new Map<string, AttendanceTiming | null>();
        for (const c of d.statedChanges) {
            const first = timingOf.get(pointKey(c));
            if (first && c.timing && first !== c.timing) twoTimings.add(pointKey(c));
            else if (!first) timingOf.set(pointKey(c), c.timing);
        }
    }
    const groups = new Map<string, { change: StatedChange; pages: DocumentFacts[]; timings: Map<AttendanceTiming | null, number> }>();
    for (const d of pages) {
        for (const c of d.statedChanges) {
            if (c.anchorKind === 'SUBJECT') continue;
            const key = twoTimings.has(pointKey(c)) ? `${pointKey(c)}|${c.timing}` : pointKey(c);
            const g = groups.get(key);
            if (!g) groups.set(key, { change: c, pages: [d], timings: new Map([[c.timing, 1]]) });
            else if (!g.pages.includes(d)) {
                g.pages.push(d);
                g.timings.set(c.timing, (g.timings.get(c.timing) ?? 0) + 1);
            }
        }
    }
    const events: EventRow[] = [];
    const issues: Issue[] = [];
    // Zero-padded: the minutes order the stored events by id, and «ev10» must not sort before «ev2».
    const id = () => `${input.cityId}:${input.meetingId}:ev${String(events.length).padStart(4, '0')}`;
    for (const g of groups.values()) {
        const stated = g.pages.length;
        if (!everyStatedChangeCounts && stated * 2 <= total) {
            issues.push({
                code: 'CHANGE_NOT_CORROBORATED', personId: g.change.personId, subjectId: g.pages[0].subjectId, decisionId: g.pages[0].decisionId,
                source: 'decision', rawText: g.change.rawText, params: { stated, total },
            });
            continue;
        }
        events.push({ ...g.change, timing: mostStatedTiming(g.timings), id: id(), reportingDocuments: stated, totalDocuments: total, source: 'decision' });
    }
    // The changes pinned to pages, in the order of their first statement in the page walk.
    let seq = 0;
    const own: OwnChange[] = [];
    const absences: AbsenceStatement[] = [];
    for (const d of pages) {
        for (const c of d.statedChanges) if (c.anchorKind === 'SUBJECT') own.push({ seq: seq++, changes: [c], pages: [d] });
        for (const a of d.perVoteAbsences) absences.push({ seq: seq++, page: d, absence: a });
    }
    const perVote = perVoteAbsenceChanges(input.subjects, absences, new Set(pages.map(d => d.subjectId)));
    own.push(...perVote.own);
    const fromAbsences = new Set<string>();
    issues.push(...perVote.issues);
    for (const o of own.sort((x, y) => x.seq - y.seq)) {
        for (const c of o.changes) {
            if (perVote.own.includes(o)) fromAbsences.add(id());
            events.push({ ...c, id: id(), reportingDocuments: o.pages.length, totalDocuments: total, source: 'decision' });
        }
    }
    return { events, issues, fromAbsences };
}

/**
 * A page of an `opening` body that lists under ΠΑΡΟΝΤΕΣ a member it says arrived
 * later: the reader moved the arrival into the list (Athens 7η jan22_2026, 4 of
 * 22 pages). The roll-call majority already settles which list stands; this names
 * the page so a person can label it. A session-start arrival is not a late
 * arrival. A return after a per-vote absence is not a stated change
 * (`DocumentFacts.perVoteAbsences`), so an arrival pinned to the page's own
 * subject is a real arrival and counts.
 */
export function lateArrivalsInOpeningList(input: Pick<DerivationInput, 'documents' | 'conventions'>): Issue[] {
    if (input.conventions?.presentListMeaning !== 'opening') return [];
    const issues: Issue[] = [];
    for (const d of usablePages(input.documents)) {
        const present = new Set(d.rollCallPresentIds ?? []);
        for (const c of d.statedChanges) {
            if (c.kind !== 'ARRIVAL' || c.anchorKind === 'SESSION_START' || !present.has(c.personId)) continue;
            issues.push({ code: 'LATE_ARRIVAL_IN_OPENING_LIST', subjectId: d.subjectId, decisionId: d.decisionId, personId: c.personId, source: 'decision', rawText: c.rawText, params: {} });
        }
    }
    return issues;
}

/**
 * Where the match step went wrong in a way the pages show. Two
 * entries of one list with one id: a list names each member once, so one match
 * is wrong (Athens ΔΣ may29_2026, «Καββαθάς Τρύφων»). One member written two ways
 * in two places is not that — the roll call's «Κων/νος» and ΤΑ ΜΕΛΗ's «Κώστας»
 * are one person. One printed name with two ids across pages: pages of two polls
 * are matched separately. Readings without `nameMatches` say nothing. No id changes.
 */
export function nameMatchIssues(input: Pick<DerivationInput, 'documents'>): Issue[] {
    const issues: Issue[] = [];
    const idsOfName = new Map<string, Set<string>>();
    for (const d of usablePages(input.documents)) {
        if (!d.nameMatches) continue;
        const idOf = new Map(d.nameMatches.filter((m): m is NameMatch & { personId: string } => m.personId !== null).map(m => [m.name, m.personId]));
        for (const list of [d.lists.rollCallPresent, d.lists.rollCallAbsent, d.lists.decisionPresent]) {
            const nameOfId = new Map<string, string>();
            for (const name of list) {
                const personId = idOf.get(name);
                if (!personId) continue;
                const other = nameOfId.get(personId);
                if (other === undefined) nameOfId.set(personId, name);
                else if (other !== name) issues.push({ code: 'NAMES_SHARE_ID', subjectId: d.subjectId, decisionId: d.decisionId, personId, source: 'decision', params: { names: `${other}, ${name}` } });
            }
        }
        for (const m of d.nameMatches) if (m.personId) idsOfName.set(m.name, (idsOfName.get(m.name) ?? new Set()).add(m.personId));
    }
    for (const [name, ids] of idsOfName) if (ids.size > 1) issues.push({ code: 'NAME_MATCHED_TWICE', source: 'decision', params: { name } });
    return issues;
}

/** The runs of per-vote absences, from the events made of them: each departure, up to the member's next return. */
function absenceRuns(subjects: OrderedSubject[], events: EventRow[], fromAbsences: ReadonlySet<string>): OutForVotes[] {
    const placed = placeEvents(subjects, events.filter(e => fromAbsences.has(e.id))).placed;
    return placed.filter(p => p.event.kind === 'DEPARTURE').map(({ event: { personId }, effectAt: from }) => {
        const returns = placed.filter(p => p.event.personId === personId && p.event.kind === 'ARRIVAL' && p.effectAt > from).map(p => p.effectAt);
        return { personId, from, to: Math.min(subjects.length, ...returns) };
    });
}

/** One member's changes in the order they happened, and where the member stands after those that take effect up to a subject. */
function walk(listed: RollCallRow['status'] | undefined, meaning: DecisionConventions['presentListMeaning'], changes: PlacedEvent[]) {
    const opening = openingStatus(listed, meaning, changes);
    const ordered: PlacedEvent[] = [];
    const after: Array<{ effectAt: number; status: RollCallRow['status'] }> = [];
    let status = opening;
    for (const effectAt of [...new Set(changes.map(c => c.effectAt))].sort((x, y) => x - y)) {
        const here = changes.filter(c => c.effectAt === effectAt);
        ordered.push(...inTimeOrder(status, here));
        status = lastChange(status, here).last.event.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
        after.push({ effectAt, status });
    }
    return { ordered, statusAt: (index: number) => after.findLast(a => a.effectAt <= index)?.status ?? opening };
}

/**
 * Drops the return from a per-vote absence where the member did not return. No page
 * states that return: the resolver makes it, because the next page does not repeat
 * the absence. A member whom the stated changes, or the roll call, have out at that
 * point stays out: «αποχώρησε κατά τη συζήτηση του 2ου θέματος» beside «απουσίαζε
 * κατά την ψηφοφορία» on item 2 is one departure and no return.
 */
export function withoutUnstatedReturns(
    subjects: OrderedSubject[], rollCall: RollCallRow[], events: EventRow[], fromAbsences: ReadonlySet<string>, meaning: DecisionConventions['presentListMeaning'],
): EventRow[] {
    const listed = new Map(rollCall.map(r => [r.personId, r.status]));
    const { placed } = placeEvents(subjects, events);
    const dropped = new Set<EventRow>();
    for (const { event, effectAt } of placed) {
        if (event.kind !== 'ARRIVAL' || !fromAbsences.has(event.id)) continue;
        const stated = placed.filter(p => p.event.personId === event.personId && !fromAbsences.has(p.event.id));
        // Nothing but absences names this member: the return is all that says they are in.
        if (stated.length === 0 && !listed.has(event.personId)) continue;
        if (walk(listed.get(event.personId), meaning, stated).statusAt(effectAt) === 'ABSENT') dropped.add(event);
    }
    return events.filter(e => !dropped.has(e));
}

/**
 * Drops the events that state nothing new. A page can restate a change an earlier
 * page stated, pinned to its own subject: every Thira page after item 3 says
 * «Κατά την ώρα της συζήτησης του θέματος προσήλθαν…» for the same two members,
 * and `resolveEvents` counts a page-pinned change on its own page, so each page
 * became an event (jun29_2026: 38 events where the meeting had 8).
 *
 * In the order the replay places them, a page-pinned change of the same kind as
 * the member's previous change, with no opposite change between, restates it: it
 * merges into that change, which counts its pages. A change anchored any other
 * way is kept, because two anchors of one change are a disagreement the resolver
 * reports (Vrilissia jun3_2026). A departure that is the first change of a member
 * absent in the opening roll call is dropped too: that member was never in the
 * room. A run of per-vote absences that starts at the first subject gives one.
 * The replay ignores both kinds; the event list and the minutes print them.
 * That departure is kept when an arrival takes effect at the same subject and can
 * come before it: the member came and left.
 *
 * A page can also print a restated change beside a new one: a member who arrived
 * at item 3 and leaves during item 8 is under both headings of page 8, and of
 * every page after it. So where a page pins an arrival and a departure to its own
 * subject, each one that an earlier change of the same kind states is a
 * restatement, whichever the page prints first. That holds only where the pages do
 * restate: `pagesOf` holds the subjects with a usable page, and more than half of
 * the other pages after the earlier change state it too. Where they do not, the
 * member left and came back during the item. With no other page to compare, it is a
 * restatement. Only `DURING` pairs: the changes made from per-vote absences are
 * `BEFORE`, and never restate.
 */
export function mergeRestatedChanges(
    subjects: OrderedSubject[], rollCall: RollCallRow[], events: EventRow[],
    pagesOf: ReadonlySet<string> = new Set(subjects.map(s => s.id)), meaning: DecisionConventions['presentListMeaning'] = 'opening',
): EventRow[] {
    const opening = new Map(rollCall.map(r => [r.personId, r.status]));
    const { placed } = placeEvents(subjects, events);
    const inOrder = [...new Set(events.map(e => e.personId))].flatMap(personId => walk(opening.get(personId), meaning, placed.filter(p => p.event.personId === personId)).ordered);
    const dropped = new Set<EventRow>();
    const absorbed = new Map<EventRow, number>();
    const previous = new Map<string, EventRow>();
    const lastOfKind = new Map<string, PlacedEvent>();
    const cameFirst = (departure: PlacedEvent) => inOrder.some(x => x.effectAt === departure.effectAt && x.event.personId === departure.event.personId
        && x.event.kind === 'ARRIVAL' && x.window[0] <= departure.window[1]);
    const pinned = (e: EventRow) => e.anchorKind === 'SUBJECT' && e.timing === 'DURING';
    const pairOnPage = (e: EventRow) => pinned(e) && events.some(x => pinned(x) && x.personId === e.personId && x.kind !== e.kind && x.anchorSubjectId === e.anchorSubjectId);
    /** Whether the pages after `earlier` restate it, so that `p` on its own page is one more restatement. */
    const pagesRestate = (earlier: PlacedEvent, p: PlacedEvent) => {
        if (earlier.event.anchorSubjectId === p.event.anchorSubjectId) return false;  // a page does not restate itself
        const statedOn = earlier.event.anchorKind === 'SUBJECT' ? subjects.findIndex(s => s.id === earlier.event.anchorSubjectId) : earlier.effectAt;
        const others = subjects.slice(statedOn + 1).filter(s => pagesOf.has(s.id) && s.id !== p.event.anchorSubjectId);
        const stating = others.filter(s => events.some(e => pinned(e) && e.personId === p.event.personId && e.kind === p.event.kind && e.anchorSubjectId === s.id));
        return others.length === 0 || stating.length * 2 > others.length;
    };
    for (const p of inOrder) {
        const { event } = p;
        const prev = previous.get(event.personId);
        if (!prev && event.kind === 'DEPARTURE' && opening.get(event.personId) === 'ABSENT' && !cameFirst(p)) {
            dropped.add(event);
            continue;
        }
        const earlier = lastOfKind.get(`${event.personId}|${event.kind}`);
        const restated = pairOnPage(event) ? (earlier && pagesRestate(earlier, p) ? earlier.event : undefined) : prev?.kind === event.kind ? prev : undefined;
        if (restated && event.anchorKind === 'SUBJECT') {
            dropped.add(event);
            absorbed.set(restated, (absorbed.get(restated) ?? 0) + event.reportingDocuments);
            continue;
        }
        previous.set(event.personId, event);
        lastOfKind.set(`${event.personId}|${event.kind}`, p);
    }
    return events
        .filter(e => !dropped.has(e))
        .map(e => absorbed.has(e) ? { ...e, reportingDocuments: Math.min(e.totalDocuments, e.reportingDocuments + absorbed.get(e)!) } : e);
}

/** The roll call, the events and their issues for one meeting. */
export function resolveSession(input: DerivationInput): ResolvedSession {
    const roll = resolveRollCall(input);
    const ev = resolveEvents(input);
    const meaning = input.conventions?.presentListMeaning ?? 'unknown';
    const absences = { runs: absenceRuns(input.subjects, ev.events, ev.fromAbsences), eventIds: ev.fromAbsences };
    const returned = withoutUnstatedReturns(input.subjects, roll.rollCall, ev.events, ev.fromAbsences, meaning);
    const events = mergeRestatedChanges(input.subjects, roll.rollCall, returned, new Set(usablePages(input.documents).map(d => d.subjectId)), meaning);
    return {
        rollCall: roll.rollCall, events, absences, missing: roll.missing, rollCallBasis: roll.rollCallBasis,
        issues: [...roll.issues, ...ev.issues, ...lateArrivalsInOpeningList(input), ...nameMatchIssues(input)],
    };
}
