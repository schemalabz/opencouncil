import type { AttendanceStatus } from '@prisma/client';
import type { DecisionConventions } from '@/lib/decisionConventions';
import { outForOwnVote, rangeCoversDecision } from './anchors';
import { placeEvents, type PlacedEvent } from './placeEvents';
import { isPageChangeOfOffice, peopleInOfficeRollCall, sourceRank } from './types';
import type { DerivedAttendanceRow, DocumentFacts, EventRow, Issue, IssueParams, OrderedSubject, RollCallRow } from './types';

export interface ReplayInput {
    subjects: OrderedSubject[];
    rollCall: RollCallRow[];
    events: EventRow[];
    documents: DocumentFacts[];
    /** The subjects that the office entered. A page of one is compared with the entry, vote by vote, in `deriveMeetingFacts`. */
    enteredSubjectIds?: ReadonlySet<string>;
    conventions: DecisionConventions | null;
    mayorPersonId: string | null;
    /** The city's mayor on the meeting date, whatever the body; on a body the mayor sits on (mayorPersonId null) a page that states the mayor apart (`mayorStatedSeparately`) does not judge them by its member list either. */
    cityMayorPersonId?: string | null;
    /** Who holds the body's chair on the meeting's date; a per-decision list does not judge them. */
    presidentPersonId?: string | null;
    /** The body's secretary, only where its conventions say the list leaves them out as well. */
    secretaryPersonId?: string | null;
}

/** Who the votes of a document are read against. */
export interface DocumentPresence { present: Set<string>; absent: Set<string> }

export interface ReplayResult {
    attendance: DerivedAttendanceRow[];
    /** Present member ids per subject (mayor excluded); absent for subjects with no rows. */
    presentBySubject: Map<string, Set<string>>;
    /** Absent member ids per subject (mayor excluded), the ABSENT rows; absent for subjects with no rows. */
    absentBySubject: Map<string, Set<string>>;
    /**
     * The same two sets as the documents have them, for the votes of a subject that
     * the office did not enter: its document is the record of its votes. They differ
     * from the two above only for a person of the office's roll call, where the pages
     * say something about that person. `absent` holds such a person only where the
     * documents themselves have them absent. Where only the office does, and the
     * page names their vote, the replay raises an ENTRY_DISAGREES at the subject.
     */
    documentPresenceBySubject: Map<string, DocumentPresence>;
    issues: Issue[];
}

/**
 * One roll-call row per person. MeetingAttendance carries one row per person per
 * source, so two sources can disagree about one person; SOURCE_PRECEDENCE decides.
 * A person keeps the position of their first row.
 *
 * The office's entry writes a manual roll call. Where it and the pages state
 * another status for one person at the start, `deriveMeetingFacts` reports
 * ENTRY_DISAGREES; where they differ at an item, `replayAttendance` does.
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
 * roll call and the stated changes up to this subject, as the documents have them
 * where the office entered another attendance) has them present: two of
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

/** What the pages say about one person at one subject, and the page or the sentence that says it. */
interface PageStatement { status: AttendanceStatus; decisionId?: string; rawText?: string }

/**
 * Roll call + placed events → who was present for each subject, along the
 * transcript order. A document's own present list (bodies that print one) wins for
 * its subject and resets the state from there; what it changed without a stated
 * event is an IMPLIED_CHANGE issue. A list that is evidently cut (`listCut`) does
 * neither, and is a LIST_CUT issue. An unknown present-list meaning, or no
 * conventions record at all, replays as an opening roll call (below).
 *
 * The office's roll call outranks the pages for each person it names, at every
 * subject: only the office's own changes move that person. What a page's list or
 * a page's change says about them is compared with the entry, and a difference is
 * an ENTRY_DISAGREES at that subject. It raises none of the codes that say the
 * page counts, so the office gets no warning about it (issue 1029).
 */
export function replayAttendance(input: ReplayInput): ReplayResult {
    const { subjects, rollCall, conventions, mayorPersonId } = input;
    const issues: Issue[] = [];
    const attendance: DerivedAttendanceRow[] = [];
    const presentBySubject = new Map<string, Set<string>>();
    const absentBySubject = new Map<string, Set<string>>();
    const documentPresenceBySubject = new Map<string, DocumentPresence>();

    // No row can come out of an empty roll call. The write step refuses such a
    // meeting before the replay runs (`derivationSkipIssue`, NO_ROLL_CALL), so
    // saying why is its job, not this one's.
    if (rollCall.length === 0) return { attendance, presentBySubject, absentBySubject, documentPresenceBySubject, issues };
    const meaning = conventions?.presentListMeaning ?? 'unknown';
    const statesPerDecision = conventions?.statesPerDecisionAttendance === true;
    // An unsettled present-list meaning (`unknown`, or no conventions record) is
    // replayed as an opening roll call, which is what every body measured so far
    // turned out to be. Opening and cumulative differ only for a late arrival, so
    // a subject carries a PRESENCE_UNKNOWN issue only in a meeting that states an
    // arrival.
    const assumeOpening = meaning === 'unknown';

    const { placed: allPlaced, issues: placeIssues } = placeEvents(subjects, input.events);
    const inOfficeRollCall = peopleInOfficeRollCall(rollCall);
    const placed = allPlaced.filter(p => !isPageChangeOfOffice(p.event, inOfficeRollCall));
    const pageChangesOfOffice = allPlaced.filter(p => isPageChangeOfOffice(p.event, inOfficeRollCall));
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
     *
     * The seeding leaves out the people of the office's roll call, which is the
     * attendance at the start whatever the pages' list means.
     */
    const seededByArrival = placed.filter(p => p.event.kind === 'ARRIVAL' && !inOfficeRollCall.has(p.event.personId));
    const statesAnArrival = seededByArrival.length > 0;
    issues.push(...placeIssues);
    const byIndex = new Map<number, EventRow[]>();
    for (const p of placed) byIndex.set(p.effectAt, [...(byIndex.get(p.effectAt) ?? []), p.event]);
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

    // Someone the roll call never named still needs a row for every subject: their
    // first placed event says which side of it they were on before it fired.
    const firstEvent = new Map<string, PlacedEvent>();
    for (const p of placed) {
        const prev = firstEvent.get(p.event.personId);
        if (!prev || p.effectAt < prev.effectAt) firstEvent.set(p.event.personId, p);
    }
    for (const [personId, p] of firstEvent) {
        if (state.has(personId)) continue;
        state.set(personId, p.event.kind === 'ARRIVAL' ? 'ABSENT' : 'PRESENT');
    }

    // A cumulative present list already contains the late arrivals, so a roll-call
    // PRESENT for someone who also has an ARRIVAL means "present by the end", not
    // "present from subject 0"; their arrival event is what puts them in the room.
    if (meaning === 'cumulative') for (const p of seededByArrival) state.set(p.event.personId, 'ABSENT');

    // For the votes of the documents, the people of the office's roll call: where the
    // last change of either source puts each one, and what the pages' changes alone
    // say. Both hold until the next change; a page's list speaks for its own subject.
    const documentState = new Map([...state].filter(([personId]) => inOfficeRollCall.has(personId)));
    const pageState = new Map<string, AttendanceStatus>();
    // Under `per_decision` this is the first page's list, which speaks for its own subject only.
    const pagesRollCall = new Map(meaning === 'per_decision' ? [] : rollCall.filter(r => r.source === 'decision').map(r => [r.personId, r.status]));
    if (meaning === 'cumulative') {
        const first = new Map<string, PlacedEvent>();
        for (const p of pageChangesOfOffice) if (p.effectAt < (first.get(p.event.personId)?.effectAt ?? Infinity)) first.set(p.event.personId, p);
        for (const [personId, p] of first) {
            if (p.event.kind !== 'ARRIVAL') continue;
            documentState.set(personId, 'ABSENT');
            pageState.set(personId, 'ABSENT');
        }
    }

    const emit = (subjectId: string, origin: DerivedAttendanceRow['origin']) => {
        const present = new Set<string>(), absent = new Set<string>();
        for (const [personId, status] of state) {
            if (personId === mayorPersonId) continue;
            attendance.push({ subjectId, personId, status, origin: inOfficeRollCall.has(personId) ? 'derived' : origin });
            (status === 'PRESENT' ? present : absent).add(personId);
        }
        presentBySubject.set(subjectId, present);
        absentBySubject.set(subjectId, absent);
    };

    /**
     * A per-vote absence is a pair on the document's own subject: out before it,
     * back after it. «Back after N» takes effect where «out before N+1» does, so a
     * member out for two decisions running has an arrival and a departure at one
     * point. Those are two documents each describing their own vote, in time order,
     * and the later one stands. Only this shape: a return stated any other way
     * against a departure is still two sources disagreeing. The resolver combines
     * the pages' per-vote absences into one departure and one arrival per run
     * (resolveSession.ts), so this settles the pair shape only when it reaches the
     * replay some other way.
     */
    const outAgainForTheNextVote = (a: EventRow, b: EventRow, i: number, subjectId: string): EventRow | null => {
        const [back, out] = a.kind === 'ARRIVAL' ? [a, b] : [b, a];
        const ownVote = (e: EventRow, timing: EventRow['timing'], anchor: string | undefined) =>
            e.anchorKind === 'SUBJECT' && e.timing === timing && anchor !== undefined && e.anchorSubjectId === anchor;
        return ownVote(back, 'AFTER', subjects[i - 1]?.id) && ownVote(out, 'BEFORE', subjectId) ? out : null;
    };

    /** The events at one index, one per person: an arrival and a departure at the same point contradict each other. */
    const settleEventsAt = (events: EventRow[], i: number, subjectId: string): { settled: EventRow[]; issues: Issue[] } => {
        const chosen = new Map<string, EventRow>();
        const issues: Issue[] = [];
        for (const e of events) {
            const prev = chosen.get(e.personId);
            if (!prev) { chosen.set(e.personId, e); continue; }
            if (prev.kind === e.kind) continue;  // the same change stated twice
            const stillOut = outAgainForTheNextVote(prev, e, i, subjectId);
            if (stillOut) { chosen.set(e.personId, stillOut); continue; }
            const [win, lose] = sourceRank(e.source) < sourceRank(prev.source) ? [e, prev] : [prev, e];
            issues.push({ code: 'SOURCES_DISAGREE', subjectId, personId: e.personId, source: win.source, rawText: win.rawText,
                params: { kind: 'event', winKind: win.kind, winRawText: win.rawText, winSource: win.source, loseRawText: lose.rawText, loseSource: lose.source } });
            chosen.set(e.personId, win);
        }
        return { settled: [...chosen.values()], issues };
    };
    /**
     * The changes that the pages state for the people of the office's roll call,
     * settled as every other event. The replay reports no contradiction between two
     * of them, because no attendance row follows either.
     */
    const pageChangesAt = subjects.map((s, i) => settleEventsAt(pageChangesOfOffice.filter(p => p.effectAt === i).map(p => p.event), i, s.id).settled);
    const afterLast = pageChangesOfOffice.filter(p => p.effectAt === subjects.length).map(p => p.event);

    subjects.forEach((s, i) => {
        const { settled: eventsHere, issues: contradictions } = settleEventsAt(byIndex.get(i) ?? [], i, s.id);
        issues.push(...contradictions);
        // What the pages say about these people here. A change has the member on the
        // other side at the subject before it, which is what shows an arrival that the
        // office did not enter. A change here and a list of this page outrank that.
        const pageSays = new Map<string, PageStatement>();
        for (const e of pageChangesAt[i + 1] ?? afterLast) pageSays.set(e.personId, { status: e.kind === 'ARRIVAL' ? 'ABSENT' : 'PRESENT', rawText: e.rawText });
        for (const e of pageChangesAt[i]) {
            const status = e.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
            pageSays.set(e.personId, { status, rawText: e.rawText });
            documentState.set(e.personId, status);
            pageState.set(e.personId, status);
        }
        for (const e of eventsHere) {
            const status = e.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
            state.set(e.personId, status);
            if (inOfficeRollCall.has(e.personId)) documentState.set(e.personId, status);
        }
        const doc = docBySubject.get(s.id);
        const listed = new Map<string, AttendanceStatus>();
        const listSays = (personId: string, status: AttendanceStatus) => {
            pageSays.set(personId, { status, decisionId: doc?.decisionId });
            listed.set(personId, status);
        };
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
                const status: AttendanceStatus = perDecisionRollCall.has(personId) && !outForThisVote.has(personId) ? 'PRESENT' : 'ABSENT';
                if (inOfficeRollCall.has(personId)) { listSays(personId, status); continue; }
                if (outForThisVote.has(personId)) { state.set(personId, status); continue; }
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
        const cut = statesPerDecision && doc?.presentIds?.length ? listCut(doc, new Map([...state, ...documentState, ...listed]), input) : null;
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
                if (inOfficeRollCall.has(personId)) { listSays(personId, status); continue; }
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
        const votersOnPage = new Set(input.enteredSubjectIds?.has(s.id) ? [] : doc?.namedVotes.map(v => v.personId));
        const present = new Set(presentBySubject.get(s.id)), absent = new Set(absentBySubject.get(s.id));
        for (const [personId, carried] of documentState) {
            if (personId === mayorPersonId) continue;
            const inDocument = listed.get(personId) ?? carried;
            // What the documents say about the member here, the most specific first: this
            // page's list or a change beside this subject, an earlier change, this page's
            // roll call, the roll call of the meeting's pages.
            const onPage = pageSays.get(personId)?.status ?? pageState.get(personId)
                ?? (pageAbsent.has(personId) ? 'ABSENT' : doc?.rollCallPresentIds?.includes(personId) ? 'PRESENT' : pagesRollCall.get(personId));
            // A page that names a member's vote states that the member was there.
            if (votersOnPage.has(personId) && state.get(personId) === 'ABSENT' && (onPage !== 'ABSENT' || inDocument === 'PRESENT')) {
                pageSays.set(personId, { status: 'PRESENT', decisionId: doc?.decisionId });
            }
            present.delete(personId);
            absent.delete(personId);
            if (inDocument === 'PRESENT') present.add(personId);
            else if (onPage === 'ABSENT') absent.add(personId);
        }
        documentPresenceBySubject.set(s.id, { present, absent });
        for (const [personId, { status, ...where }] of pageSays) {
            const entered = state.get(personId);
            if (entered && entered !== status) issues.push({ code: 'ENTRY_DISAGREES', subjectId: s.id, personId, ...where, source: 'manual',
                params: { kind: 'attendance', entered, document: status } });
        }
    });
    return { attendance, presentBySubject, absentBySubject, documentPresenceBySubject, issues };
}
