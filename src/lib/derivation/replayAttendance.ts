import type { AttendanceStatus } from '@prisma/client';
import type { DecisionConventions } from '@/lib/decisionConventions';
import { outForOwnVote, rangeCoversDecision } from './anchors';
import { lastChange, openingStatus } from './orderChanges';
import { placeEvents, type PlacedEvent } from './placeEvents';
import { sourceRank } from './types';
import type { DerivedAttendanceRow, DocumentFacts, EventRow, Issue, IssueParams, OrderedSubject, OutForVotes, RollCallRow } from './types';

export interface ReplayInput {
    subjects: OrderedSubject[];
    rollCall: RollCallRow[];
    events: EventRow[];
    documents: DocumentFacts[];
    conventions: DecisionConventions | null;
    mayorPersonId: string | null;
    /** The city's mayor on the meeting date, whatever the body; on a body the mayor sits on (mayorPersonId null) a page that states the mayor apart (`mayorStatedSeparately`) does not judge them by its member list either. */
    cityMayorPersonId?: string | null;
    /** Who holds the body's chair on the meeting's date; a per-decision list does not judge them. */
    presidentPersonId?: string | null;
    /** The body's secretary, only where its conventions say the list leaves them out as well. */
    secretaryPersonId?: string | null;
    /**
     * The runs of per-vote absences. A run takes the member out of its own subjects
     * and changes nothing after it: no page states the return, so where the member
     * stands then is what the stated changes say. `eventIds` are the events the
     * resolver made from the runs, which the minutes print.
     */
    absences?: { runs: OutForVotes[]; eventIds: ReadonlySet<string> };
}

export interface ReplayResult {
    attendance: DerivedAttendanceRow[];
    /** Present member ids per subject (mayor excluded); absent for subjects with no rows. */
    presentBySubject: Map<string, Set<string>>;
    /** Absent member ids per subject (mayor excluded), the ABSENT rows; absent for subjects with no rows. */
    absentBySubject: Map<string, Set<string>>;
    issues: Issue[];
}

/**
 * One roll-call row per person. MeetingAttendance carries one row per person per
 * source, so two sources can disagree about one person; SOURCE_PRECEDENCE decides.
 * A person keeps the position of their first row.
 *
 * The disagreement is not reported: the pages resolve to one row per person
 * (resolveSession) and no other source writes a roll call yet, so two rows of
 * one person never reach this. A report belongs here when manual entry ships.
 */
function rankRollCall(rollCall: RollCallRow[]): Map<string, RollCallRow> {
    const rows = new Map<string, RollCallRow>();
    for (const r of rollCall) {
        const prev = rows.get(r.personId);
        if (!prev || (prev.status !== r.status && sourceRank(r.source) < sourceRank(prev.source))) rows.set(r.personId, r);
    }
    return rows;
}

/**
 * Whether a per-decision member list's (ΤΑ ΜΕΛΗ) silence about `personId` states
 * nothing about them, so their absence from it must not be read as absence: the
 * body's own mayor, always (the list omits them by construction, and their
 * being named is not judged either); otherwise whoever presides or chairs this
 * decision, the secretary or their stand-in where the body's rule leaves the list
 * without them, and the city's mayor where the body states them in a sentence of
 * their own — but only where the list does not itself name them, since a body
 * that does name one of these people is still believed. This is the one place
 * the exemption is written.
 */
export function notWrittenInList(
    personId: string,
    presentInList: boolean,
    input: Pick<ReplayInput, 'mayorPersonId' | 'presidentPersonId' | 'secretaryPersonId' | 'conventions' | 'cityMayorPersonId'>,
    doc: Pick<DocumentFacts, 'presidedById' | 'actingSecretaryId'>,
): boolean {
    if (personId === input.mayorPersonId) return true;
    const actingSecretary = input.secretaryPersonId !== null && input.secretaryPersonId !== undefined ? doc.actingSecretaryId : null;
    const mayorWrittenApart = input.conventions?.mayorStatedSeparately === true && personId === input.cityMayorPersonId;
    const exempt = personId === input.presidentPersonId || personId === doc.presidedById || personId === input.secretaryPersonId
        || personId === actingSecretary || mayorWrittenApart;
    return exempt && !presentInList;
}

/**
 * What a page's own member list (ΤΑ ΜΕΛΗ) evidently lost, or null when nothing
 * shows that it lost anything. The reader stops at a window of pages, and a list
 * that runs past it comes back cut: Argos 62ΟΒΩΨΔ-Ε7Π keeps names 1–13 of 20, and
 * the four ΚΑΤΑ and the one ΠΑΡΩΝ the page names are all among the lost ones.
 *
 * The evidence is a member the page names with a vote, whom the list leaves out
 * while the page's own roll call names them present and the replay (`state`, the
 * roll call and the stated changes up to this subject) has them present: two of
 * the page's own statements against its list. Not evidence:
 * - ΑΠΟΧΗ (`DID_NOT_VOTE`). A clerk leaves a member who declined to take part out
 *   of the list: Chalandri ΨΜΒΣΩΗΔ-ΕΛ4, read whole, names neither of its two.
 * - A voter whom the page's roll call names absent. The list and the roll call
 *   agree, and the vote is the misread: Vrilissia 9Ο6ΒΩ9Ρ-Τ5Β names FOR the member
 *   the page says arrived after that very vote.
 * - A list shorter than the replay. Of 13 such pages on the sample and baseline
 *   databases, only Argos 62ΟΒΩΨΔ-Ε7Π was cut; the others leave out an expelled
 *   member, a secretary who signs apart, a member who abstained, or a member the
 *   replay has present on a misplaced arrival.
 *
 * `listed` and `expected` count the members the list judges (`notWrittenInList`).
 */
function listCut(doc: DocumentFacts, state: ReadonlyMap<string, AttendanceStatus>, input: ReplayInput): IssueParams['LIST_CUT'] | null {
    const listed = new Set(doc.presentIds ?? []);
    const judged = (personId: string) => !notWrittenInList(personId, listed.has(personId), input, doc);
    const pageAbsent = new Set(doc.rollCallAbsentIds ?? []);
    const pagePresent = new Set((doc.rollCallPresentIds ?? []).filter(personId => !pageAbsent.has(personId)));
    const voters = new Set(doc.namedVotes
        .filter(v => v.vote !== 'DID_NOT_VOTE' && !listed.has(v.personId) && judged(v.personId)
            && pagePresent.has(v.personId) && state.get(v.personId) === 'PRESENT')
        .map(v => v.personId));
    if (voters.size === 0) return null;
    return {
        listed: [...listed].filter(judged).length,
        expected: [...state].filter(([personId, status]) => status === 'PRESENT' && judged(personId)).length,
        voters: voters.size,
    };
}

/**
 * Roll call + placed events → who was present for each subject, along the
 * transcript order. A document's own present list (bodies that print one) wins for
 * its subject and resets the state from there; what it changed without a stated
 * event is an IMPLIED_CHANGE issue. A list that is evidently cut (`listCut`) does
 * neither, and is a LIST_CUT issue. An unknown present-list meaning, or no
 * conventions record at all, replays as an opening roll call (below).
 */
export function replayAttendance(input: ReplayInput): ReplayResult {
    const { subjects, rollCall, conventions, mayorPersonId } = input;
    const issues: Issue[] = [];
    const attendance: DerivedAttendanceRow[] = [];
    const presentBySubject = new Map<string, Set<string>>();
    const absentBySubject = new Map<string, Set<string>>();

    // No row can come out of an empty roll call. The write step refuses such a
    // meeting before the replay runs (`derivationSkipIssue`, NO_ROLL_CALL), so
    // saying why is its job, not this one's.
    if (rollCall.length === 0) return { attendance, presentBySubject, absentBySubject, issues };
    const meaning = conventions?.presentListMeaning ?? 'unknown';
    const statesPerDecision = conventions?.statesPerDecisionAttendance === true;
    // An unsettled present-list meaning (`unknown`, or no conventions record) is
    // replayed as an opening roll call, which is what every body measured so far
    // turned out to be. Opening and cumulative differ only for a late arrival, so
    // a subject carries a PRESENCE_UNKNOWN issue only in a meeting that states an
    // arrival.
    const assumeOpening = meaning === 'unknown';

    const { placed, issues: placeIssues } = placeEvents(subjects, input.events);
    /**
     * `opening` and `cumulative` part company in exactly one place: seeding the
     * people who have an ARRIVAL (below). A meeting that states no arrival derives
     * identically under either, so an unsettled body is not a doubt about these
     * rows, and saying so on every subject buries the issues that are.
     *
     * Measured 2026-09-19 over 358 stored readings: eight bodies state no arrival
     * at all — not as a stated change, not as a per-decision list that grows, not
     * as a line after ΑΠΟΦΑΣΙΖΕΙ — and they raised 86 of 208 issues between them.
     * The condition is per meeting, so the doubt returns the moment one does.
     */
    const statesAnArrival = placed.some(p => p.event.kind === 'ARRIVAL');
    issues.push(...placeIssues);
    const byIndex = new Map<number, PlacedEvent[]>();
    for (const p of placed) byIndex.set(p.effectAt, [...(byIndex.get(p.effectAt) ?? []), p]);
    const docBySubject = new Map(input.documents.map(d => [d.subjectId, d]));
    /**
     * Per subject, the members a range of decisions on any page puts out of the
     * room for that subject's decision, with the sentence. The run's departure is
     * at its first subject, so a later subject of the range has no event of its own.
     */
    const outByRange = new Map<string, Map<string, string>>();
    for (const d of input.documents) {
        for (const a of d.perVoteAbsences) {
            if (a.decisionNumberFrom === null) continue;
            for (const s of subjects) {
                if (!rangeCoversDecision(a, s.decisionNumber)) continue;
                const out = outByRange.get(s.id) ?? new Map<string, string>();
                outByRange.set(s.id, out);
                if (!out.has(a.personId)) out.set(a.personId, a.rawText);
            }
        }
    }

    const state = new Map<string, AttendanceStatus>([...rankRollCall(rollCall)].map(([personId, r]) => [personId, r.status]));

    const changesOf = new Map<string, PlacedEvent[]>();
    const fromAbsence = (e: EventRow) => input.absences?.eventIds.has(e.id) ?? false;
    for (const p of placed) if (!fromAbsence(p.event)) changesOf.set(p.event.personId, [...(changesOf.get(p.event.personId) ?? []), p]);
    // Someone the roll call never named still needs a row for every subject, and a
    // cumulative list does not say when a late member came: their changes do.
    for (const [personId, changes] of changesOf) state.set(personId, openingStatus(state.get(personId), meaning, changes));
    // A member only a per-vote absence names was there: the page says for which votes they were not.
    for (const run of input.absences?.runs ?? []) if (!state.has(run.personId)) state.set(run.personId, 'PRESENT');
    // An event of a better source than the pages, during the run, ends it.
    const endsRun = (p: PlacedEvent) => sourceRank(p.event.source) < sourceRank('decision');
    const outForVote = (personId: string, i: number) => (input.absences?.runs ?? []).some(r => r.personId === personId && r.from <= i && i < r.to
        && !placed.some(p => endsRun(p) && p.event.personId === personId && r.from <= p.effectAt && p.effectAt <= i));

    const emit = (subjectId: string, origin: DerivedAttendanceRow['origin']) => {
        const present = new Set<string>(), absent = new Set<string>();
        for (const [personId, status] of state) {
            if (personId === mayorPersonId) continue;
            attendance.push({ subjectId, personId, status, origin });
            (status === 'PRESENT' ? present : absent).add(personId);
        }
        presentBySubject.set(subjectId, present);
        absentBySubject.set(subjectId, absent);
    };

    /**
     * The events at one index, one per person: the last one in the order they
     * happened (`lastChange`). A member who is out two decisions running has a
     * return and a new absence at one index, and the order settles those too. A
     * pair of one source that no order explains is reported, and so are two
     * sources that disagree about the last change; the better source stands.
     */
    const settleEventsAt = (i: number, subjectId: string): EventRow[] => {
        const byPerson = new Map<string, PlacedEvent[]>();
        for (const p of byIndex.get(i) ?? []) if (!fromAbsence(p.event)) byPerson.set(p.event.personId, [...(byPerson.get(p.event.personId) ?? []), p]);
        return [...byPerson].map(([personId, changes]) => {
            const sources = [...new Set(changes.map(c => c.event.source))].sort((x, y) => sourceRank(x) - sourceRank(y));
            const [best, ...others] = sources.map(source => lastChange(state.get(personId) ?? 'ABSENT', changes.filter(c => c.event.source === source)));
            const win = best.last.event;
            const lose = best.against?.event ?? others.find(o => o.last.event.kind !== win.kind)?.last.event;
            if (lose) issues.push({ code: 'SOURCES_DISAGREE', subjectId, personId, source: win.source, rawText: win.rawText,
                params: { kind: 'event', winKind: win.kind, winRawText: win.rawText, winSource: win.source, loseRawText: lose.rawText, loseSource: lose.source } });
            return win;
        });
    };

    subjects.forEach((s, i) => {
        const settled = settleEventsAt(i, s.id);
        for (const e of settled) state.set(e.personId, e.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT');
        // Members out for this vote are absent on this subject only; `state` gets their own status back after it.
        const steppedOut = new Map([...state].filter(([personId]) => outForVote(personId, i)));
        for (const personId of steppedOut.keys()) state.set(personId, 'ABSENT');
        const eventsHere = [...(byIndex.get(i) ?? []).map(p => p.event).filter(e => fromAbsence(e) && (e.kind === 'DEPARTURE') === steppedOut.has(e.personId)), ...settled.filter(e => !steppedOut.has(e.personId))];
        const doc = docBySubject.get(s.id);
        // A per-decision roll call is this document's own statement of who was in
        // the room for its item — Argos ΔΣ prints Μπουλούκος under ΑΠΟΝΤΕΣ on items
        // 1–2 and under ΠΑΡΟΝΤΕΣ from item 3, where he «προσήλθε». The page states
        // the state; nothing is implied, and a subject with no document keeps the
        // last one read. Where the page also prints ΤΑ ΜΕΛΗ the two are one
        // statement made twice, and a member they disagree on is reported. A
        // member the page names under both headings is absent.
        const pageAbsent = new Set(doc?.rollCallAbsentIds ?? []);
        const perDecisionRollCall = meaning === 'per_decision' && doc?.rollCallPresentIds
            ? new Set(doc.rollCallPresentIds.filter(personId => !pageAbsent.has(personId))) : null;
        const namedByPageRollCall = perDecisionRollCall ? new Set([...perDecisionRollCall, ...pageAbsent]) : null;
        if (perDecisionRollCall && doc) {
            const eventHere = new Map(eventsHere.map(e => [e.personId, e]));
            // The page's own word that a member was out for this decision outranks its
            // roll call, as a departure pinned here does below. A run of per-vote
            // absences has one departure, before its first subject, so the later
            // subjects of the run have no event of their own to say it.
            const outForThisVote = outForOwnVote(doc, s.decisionNumber);
            for (const personId of new Set([...doc.rollCallPresentIds ?? [], ...doc.rollCallAbsentIds ?? []])) {
                if (personId === mayorPersonId) continue;
                if (outForThisVote.has(personId)) { state.set(personId, 'ABSENT'); continue; }
                const status: AttendanceStatus = perDecisionRollCall.has(personId) ? 'PRESENT' : 'ABSENT';
                const contradicted = eventHere.get(personId);
                const rangeSentence = outByRange.get(s.id)?.get(personId);
                if (!contradicted && status === 'PRESENT' && rangeSentence !== undefined) {
                    // A range on another page puts the member out for this decision, and
                    // this page lists them present without stating the absence: the page's
                    // roll call is the state, and the disagreement is reported.
                    issues.push({ code: 'SOURCES_DISAGREE', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision',
                        rawText: rangeSentence, params: { kind: 'statedList', status, eventKind: 'DEPARTURE', rawText: rangeSentence } });
                }
                if (contradicted && (contradicted.kind === 'ARRIVAL') !== (status === 'PRESENT')) {
                    // A departure the page states for this very item («κατά την λήψη της
                    // παρούσας απόφασης είχαν αποχωρήσει») is its more specific word on that
                    // person and outranks its roll call, as it outranks the members list. Any
                    // other change it contradicts is the page against itself: the roll call
                    // is the state and wins, and the change is reported, not overwritten.
                    if (contradicted.kind === 'DEPARTURE' && contradicted.anchorKind === 'SUBJECT' && contradicted.anchorSubjectId === s.id) continue;
                    issues.push({ code: 'SOURCES_DISAGREE', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision',
                        rawText: contradicted.rawText, params: { kind: 'statedList', status, eventKind: contradicted.kind, rawText: contradicted.rawText } });
                }
                state.set(personId, status);
            }
        }
        // A cut list states nothing about the names it lost, so the subject replays as a
        // page with no list: the roll call and the stated changes decide.
        const cut = statesPerDecision && doc?.presentIds?.length ? listCut(doc, state, input) : null;
        if (cut && doc) issues.push({ code: 'LIST_CUT', subjectId: s.id, decisionId: doc.decisionId, source: 'decision', params: cut });
        if (statesPerDecision && doc?.presentIds?.length && !cut) {
            // The document's own list *is* the attendance from here on.
            // A present-only list therefore makes everyone it omits absent, which is
            // how a body that never prints an absent list reports a departure.
            const statedPresent = new Set(doc.presentIds);
            const stated = new Map<string, AttendanceStatus>();
            for (const personId of [...state.keys(), ...doc.presentIds, ...(doc.absentIds ?? [])]) {
                // A per-decision member list is ΤΑ ΜΕΛΗ — it omits the mayor by
                // construction, so their absence from it states nothing about them. Nor
                // does it about whoever presides, the secretary or their stand-in where
                // the body's rule leaves the list without them, or, where the body states
                // the mayor in a sentence of its own (`mayorStatedSeparately`), the city's
                // mayor: their state then comes from the roll call and their own stated
                // changes, the same as a member the list does not judge.
                if (notWrittenInList(personId, statedPresent.has(personId), input, doc)) continue;
                stated.set(personId, statedPresent.has(personId) ? 'PRESENT' : 'ABSENT');
            }
            const eventHere = new Map(eventsHere.map(e => [e.personId, e]));
            for (const [personId, status] of stated) {
                const before = state.get(personId);
                const contradicted = eventHere.get(personId);
                if (before !== undefined && before !== status) {
                    // The list is the clerk's last word on who decided and outlives every
                    // phrasing of a departure (Argos: «αποβλήθηκε… από την συνέχεια της
                    // συνεδρίασης», which no roll call moved for). A member the roll call has
                    // and the list drops is the list knowing more, and only worth a note; a
                    // member the list adds that no roll call has is how a misread column
                    // (ΑΠΟΧΩΡΗΣΑΝΤΕΣ as the list) shows up, and stays a warning. Two codes
                    // rather than one, because the two carry different severities and
                    // severity follows the code; there are two statuses and the sides
                    // disagree, so the code alone says which way round the pair is.
                    // Only for a member the page's roll call names: for anyone else
                    // `before` is the state carried from earlier pages, and quoting it
                    // as this page's roll call would state what the page never said.
                    if (namedByPageRollCall?.has(personId)) issues.push(status === 'ABSENT'
                        ? { code: 'LIST_DROPS_PRESENT', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision', params: {} }
                        : { code: 'LIST_ADDS_ABSENT', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision', params: {} });
                    else if (contradicted) issues.push({ code: 'SOURCES_DISAGREE', subjectId: s.id, personId, decisionId: doc.decisionId,
                        source: 'decision', rawText: contradicted.rawText,
                        params: { kind: 'statedList', status, eventKind: contradicted.kind, rawText: contradicted.rawText } });
                    else issues.push({ code: 'IMPLIED_CHANGE', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision',
                        params: { status } });
                }
                state.set(personId, status);
            }
            emit(s.id, 'stated');
        } else {
            emit(s.id, 'derived');
            if (assumeOpening && statesAnArrival) {
                issues.push({ code: 'PRESENCE_UNKNOWN', subjectId: s.id, source: null, params: { reason: 'assumedOpening' } });
            }
        }
        for (const [personId, status] of steppedOut) if (state.get(personId) === 'ABSENT') state.set(personId, status);
    });
    return { attendance, presentBySubject, absentBySubject, issues };
}
