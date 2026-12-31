import type { AttendanceStatus, DataSource } from '@prisma/client';
import type { DecisionConventions, PresentListMeaning } from '@/lib/decisionConventions';
import { outForOwnVote, rangeCoversDecision } from './anchors';
import { deriveVotes } from './deriveVotes';
import { inTimeOrder, lastChange, openingStatus } from './orderChanges';
import { placeEvents, type PlacedEvent } from './placeEvents';
import { peopleInOfficeRollCall, sourceRank } from './types';
import type { DerivedAttendanceRow, DocumentFacts, EventRow, Issue, IssueParams, OrderedSubject, OutForVotes, RollCallRow } from './types';

export interface ReplayInput {
    subjects: OrderedSubject[];
    rollCall: RollCallRow[];
    /** See `DerivationInput`. Read only beside an office roll call. */
    unnamedAtStart?: RollCallRow[];
    events: EventRow[];
    documents: DocumentFacts[];
    /** The subjects that the office entered. A page of one is compared with the entry, vote by vote, in `deriveMeetingFacts`. */
    enteredSubjectIds?: ReadonlySet<string>;
    /** The differences already reported between the opening roll call of the office and the one of the pages. */
    rollCallDifferences?: readonly Issue[];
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

/** Who is present and who is absent at one subject (mayor excluded). */
export interface Presence { present: Set<string>; absent: Set<string> }

export interface ReplayResult {
    attendance: DerivedAttendanceRow[];
    /** Present member ids per subject (mayor excluded); absent for subjects with no rows. */
    presentBySubject: Map<string, Set<string>>;
    /** Absent member ids per subject (mayor excluded), the ABSENT rows; absent for subjects with no rows. */
    absentBySubject: Map<string, Set<string>>;
    /**
     * The same two sets as the documents alone state them: what a check of a page
     * reads, so no check depends on the attendance of the office. Absent for every
     * subject where the documents resolve no roll call: alone, they derive nothing.
     */
    documentPresenceBySubject: Map<string, Presence>;
    /**
     * The present members that the votes of a subject's document are inferred for,
     * where the office did not enter the subject: as the documents alone have them.
     * Where the documents resolve no roll call, the office's attendance, moved by
     * what the pages state.
     */
    documentVotersBySubject: Map<string, Set<string>>;
    issues: Issue[];
}

/**
 * One roll-call row per person; SOURCE_PRECEDENCE decides between two sources that
 * are not the office. The office's own roll call is a replay of its own
 * (`replayAttendance`). A person keeps the position of their first row.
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
 * while the page's own roll call names them present and the replay of the documents
 * (`state`, their roll call and the stated changes up to this subject) has them
 * present: two of the page's own statements against its list. Not evidence:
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

/** The statuses that one of a page's two roll-call lists gives. */
const perPage = (personIds: string[] | null | undefined, status: AttendanceStatus) => (personIds ?? []).map(personId => [personId, status] as const);

/** What the pages say about one person at one subject, and the page or the sentence that says it. */
interface PageStatement { status: AttendanceStatus; decisionId?: string; rawText?: string }

/** One subject of a replay: the status of every person, the mayor included. */
interface ReplayedSubject {
    subjectId: string;
    status: Map<string, AttendanceStatus>;
    origin: DerivedAttendanceRow['origin'];
    /** What the pages say at this subject about each person of `enteredPeople`. */
    pageSays: Map<string, PageStatement>;
    /** The last word of the pages about each of them: this page's list, else the last change that they state. */
    lastWord: Map<string, AttendanceStatus>;
}

/**
 * Roll call + placed events → who was present for each subject, along the
 * transcript order. A document's own present list (bodies that print one) wins for
 * its subject and resets the state from there; what it changed without a stated
 * event is an IMPLIED_CHANGE issue. A list that is evidently cut (`listCut`) does
 * neither, and is a LIST_CUT issue. An unknown present-list meaning, or no
 * conventions record at all, replays as an opening roll call (below).
 *
 * The attendance of the office and the attendance that the documents state are
 * two facts, and each is one replay (`replaySource`) of its own rows. They meet here only: a person whom the office entered takes the rows of
 * the office, every other person takes the rows of the documents, and the checks
 * and the votes of the documents read the replay of the documents. A page that
 * says something else about an entered person is an ENTRY_DISAGREES at that
 * subject, which the office does not see (issue 1029). So is a difference that no
 * page states, where the votes of a document use it (`voteAttendanceDifferences`).
 */
export function replayAttendance(input: ReplayInput): ReplayResult {
    const { subjects, mayorPersonId } = input;
    const attendance: DerivedAttendanceRow[] = [];
    const presentBySubject = new Map<string, Set<string>>();
    const absentBySubject = new Map<string, Set<string>>();
    const documentPresenceBySubject = new Map<string, Presence>();
    const documentVotersBySubject = new Map<string, Set<string>>();

    // No row can come out of an empty roll call. The write step refuses such a
    // meeting before the replay runs (`derivationSkipIssue`, NO_ROLL_CALL), so
    // saying why is its job, not this one's.
    if (input.rollCall.length === 0) return { attendance, presentBySubject, absentBySubject, documentPresenceBySubject, documentVotersBySubject, issues: [] };
    const presenceOf = (status: ReadonlyMap<string, AttendanceStatus>): Presence => {
        const members = [...status].filter(([personId]) => personId !== mayorPersonId);
        const having = (wanted: AttendanceStatus) => new Set(members.filter(([, s]) => s === wanted).map(([personId]) => personId));
        return { present: having('PRESENT'), absent: having('ABSENT') };
    };

    const enteredPeople = peopleInOfficeRollCall(input.rollCall);
    const isOffices = (row: { source: DataSource }) => enteredPeople.size > 0 && row.source === 'manual';
    for (const e of input.events) if (isOffices(e)) enteredPeople.add(e.personId);
    const documentRollCall = input.rollCall.filter(r => !isOffices(r));
    const documents = replaySource({ ...input, rollCall: documentRollCall, events: input.events.filter(e => !isOffices(e)) },
        input.conventions?.presentListMeaning ?? 'unknown', enteredPeople,
        documentRollCall.length > 0 ? new Map() : new Map([...input.rollCall.filter(isOffices), ...input.unnamedAtStart ?? []].map(r => [r.personId, r.status])));
    // The roll call of the office is the attendance at the start, whatever the pages' list means.
    const office = enteredPeople.size === 0 ? null
        : replaySource({ ...input, rollCall: [...input.rollCall.filter(isOffices), ...input.unnamedAtStart ?? []], events: input.events.filter(isOffices), documents: [], absences: undefined }, 'opening', new Set());
    const issues = [...documents.issues, ...office?.issues ?? []];
    const docBySubject = new Map(input.documents.map(d => [d.subjectId, d]));
    const compared: ComparedAttendance[] = [];

    documents.subjects.forEach(({ subjectId, status: stated, origin, pageSays, lastWord }, i) => {
        const entered = office?.subjects[i].status ?? new Map<string, AttendanceStatus>();
        const status = new Map([...stated, ...entered]);
        for (const [personId, s] of status) {
            if (personId !== mayorPersonId) attendance.push({ subjectId, personId, status: s, origin: entered.has(personId) ? 'derived' : origin });
        }
        const { present, absent } = presenceOf(status);
        presentBySubject.set(subjectId, present);
        absentBySubject.set(subjectId, absent);
        const alone = documentRollCall.length > 0 ? presenceOf(stated) : null;
        if (alone) documentPresenceBySubject.set(subjectId, alone);
        const voters = alone?.present ?? presenceOf(new Map([...status, ...lastWord])).present;
        documentVotersBySubject.set(subjectId, voters);
        compared.push({ subjectId, entered, voters });

        // A page that names a member's vote states that the member was there, unless
        // the documents have them absent: that is a VOTE_BY_ABSENT_MEMBER.
        const doc = docBySubject.get(subjectId);
        if (doc && !input.enteredSubjectIds?.has(subjectId)) for (const { personId } of doc.namedVotes) {
            if (personId !== mayorPersonId && entered.get(personId) === 'ABSENT' && !alone?.absent.has(personId)) {
                pageSays.set(personId, { status: 'PRESENT', decisionId: doc.decisionId });
            }
        }
        for (const [personId, { status: said, ...where }] of pageSays) {
            const byOffice = entered.get(personId);
            if (byOffice && byOffice !== said) issues.push({ code: 'ENTRY_DISAGREES', subjectId, personId, ...where, source: 'manual',
                params: { kind: 'attendance', entered: byOffice, document: said } });
        }
    });
    issues.push(...voteAttendanceDifferences(input, compared, [...issues, ...input.rollCallDifferences ?? []]));
    return { attendance, presentBySubject, absentBySubject, documentPresenceBySubject, documentVotersBySubject, issues };
}

/** One subject, with the attendance of the office and the members that the votes of its document have present. */
interface ComparedAttendance { subjectId: string; entered: ReadonlyMap<string, AttendanceStatus>; voters: ReadonlySet<string> }

/**
 * Where the votes of a document contradict the attendance that the office
 * entered: a member with a vote whom the office has absent, or a member whom the
 * office has present and who gets no vote. The two results are compared, so it
 * does not matter whether a page says anything at the subject. Where the vote of
 * the member fits the office's attendance, the two attendances can still differ:
 * a page that names every voter leaves out the member who left. That is no
 * contradiction.
 *
 * One difference runs over consecutive subjects for as long as both sides stay as
 * they are. It gives one issue, at its first subject with such a vote, and none
 * where `reported` has it at any subject of the run, or at the start.
 */
function voteAttendanceDifferences(input: ReplayInput, subjects: ComparedAttendance[], reported: readonly Issue[]): Issue[] {
    const issues: Issue[] = [];
    const docBySubject = new Map(input.documents.filter(d => d.hasExtraction && !input.enteredSubjectIds?.has(d.subjectId)).map(d => [d.subjectId, d]));
    const votedDocs = subjects.flatMap(({ subjectId, voters }) => {
        const doc = docBySubject.get(subjectId);
        const votes = doc ? deriveVotes(doc, new Set(voters), input.mayorPersonId).votes : [];
        return doc && votes.length > 0 ? [{ doc, voted: new Set(votes.map(v => v.personId)) }] : [];
    });
    const differences = reported.flatMap(i => (i.code === 'ENTRY_DISAGREES' && (i.params.kind === 'attendance' || i.params.kind === 'rollCall')
        ? [{ personId: i.personId, subjectId: i.subjectId, entered: i.params.entered }] : []));
    for (const personId of new Set(subjects.flatMap(s => [...s.entered.keys()]))) {
        if (personId === input.mayorPersonId) continue;
        const own = differences.filter(d => d.personId === personId);
        const differenceAt = (s: ComparedAttendance) => {
            const entered = s.entered.get(personId);
            const document: AttendanceStatus = s.voters.has(personId) ? 'PRESENT' : 'ABSENT';
            return entered && entered !== document ? { entered, document } : null;
        };
        for (let start = 0, end; start < subjects.length; start = end) {
            end = start + 1;
            const difference = differenceAt(subjects[start]);
            if (!difference) continue;
            while (end < subjects.length && differenceAt(subjects[end])?.entered === difference.entered) end++;
            const run = subjects.slice(start, end).map(s => s.subjectId);
            const doc = votedDocs.find(d => run.includes(d.doc.subjectId) && d.voted.has(personId) !== (difference.entered === 'PRESENT'))?.doc;
            const isReported = own.some(d => (d.subjectId ? run.includes(d.subjectId) : start === 0 && d.entered === difference.entered));
            if (doc && !isReported) issues.push({ code: 'ENTRY_DISAGREES', subjectId: doc.subjectId, personId, decisionId: doc.decisionId, source: 'manual',
                params: { kind: 'attendance', ...difference } });
        }
    }
    return issues;
}

/**
 * The replay of one source: the office's entry, or the documents. For the people
 * whom the office entered (`enteredPeople`), the replay of the documents also
 * collects what the pages say about them. It raises none of the codes that say
 * that the page counts for them, because their rows are the office's.
 * `atStart` is the office's word on where they stood, for pages that give no roll
 * call: it orders two changes of one member at one subject.
 */
function replaySource(
    input: ReplayInput, meaning: PresentListMeaning, enteredPeople: ReadonlySet<string>, atStart: ReadonlyMap<string, AttendanceStatus> = new Map(),
): { subjects: ReplayedSubject[]; issues: Issue[] } {
    const { subjects, rollCall, conventions, mayorPersonId } = input;
    const issues: Issue[] = [];
    const replayed: ReplayedSubject[] = [];
    const report = (issue: Issue) => { if (!issue.personId || !enteredPeople.has(issue.personId)) issues.push(issue); };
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
     *
     * An arrival of a person whom the office entered puts no row in doubt.
     */
    const arrivals = placed.filter(p => p.event.kind === 'ARRIVAL');
    const statesAnArrival = arrivals.some(p => !enteredPeople.has(p.event.personId));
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

    const byPerson = (changes: PlacedEvent[]) => {
        const of = new Map<string, PlacedEvent[]>();
        for (const p of changes) of.set(p.event.personId, [...(of.get(p.event.personId) ?? []), p]);
        return of;
    };
    const fromAbsence = (e: EventRow) => input.absences?.eventIds.has(e.id) ?? false;
    const changesOf = byPerson(placed.filter(p => !fromAbsence(p.event)));
    const changesAt = (i: number) => byPerson((byIndex.get(i) ?? []).filter(p => !fromAbsence(p.event)));
    // Someone the roll call never named still needs a row for every subject, and a
    // cumulative list does not say when a late member came: their changes do.
    for (const [personId, changes] of changesOf) state.set(personId, openingStatus(state.get(personId) ?? atStart.get(personId), meaning, changes));
    // A member only a per-vote absence names was there: the page says for which votes they were not.
    for (const run of input.absences?.runs ?? []) if (!state.has(run.personId)) state.set(run.personId, 'PRESENT');
    // An event of a better source than the pages, during the run, ends it.
    const endsRun = (p: PlacedEvent) => sourceRank(p.event.source) < sourceRank('decision');
    const outForVote = (personId: string, i: number) => (input.absences?.runs ?? []).some(r => r.personId === personId && r.from <= i && i < r.to
        && !placed.some(p => endsRun(p) && p.event.personId === personId && r.from <= p.effectAt && p.effectAt <= i));

    /** The last change that the pages state for each person whom the office entered; on a cumulative list, absent before an arrival. */
    const changed = new Map<string, AttendanceStatus>();
    if (meaning === 'cumulative') for (const [personId, changes] of changesOf) {
        if (enteredPeople.has(personId) && changes.some(c => c.event.kind === 'ARRIVAL') && state.get(personId) === 'ABSENT') changed.set(personId, 'ABSENT');
    }

    /**
     * The events at one index, one per person: the last one in the order they
     * happened (`lastChange`). A member who is out two decisions running has a
     * return and a new absence at one index, and the order settles those too. A
     * pair of one source that no order explains is reported, and so are two
     * sources that disagree about the last change; the better source stands.
     */
    const settleEventsAt = (i: number, subjectId: string): EventRow[] => [...changesAt(i)].map(([personId, changes]) => {
        const sources = [...new Set(changes.map(c => c.event.source))].sort((x, y) => sourceRank(x) - sourceRank(y));
        const [best, ...others] = sources.map(source => lastChange(state.get(personId) ?? 'ABSENT', changes.filter(c => c.event.source === source)));
        const win = best.last.event;
        const lose = best.against?.event ?? others.find(o => o.last.event.kind !== win.kind)?.last.event;
        if (lose) report({ code: 'SOURCES_DISAGREE', subjectId, personId, source: win.source, rawText: win.rawText,
            params: { kind: 'event', winKind: win.kind, winRawText: win.rawText, winSource: win.source, loseRawText: lose.rawText, loseSource: lose.source } });
        return win;
    });

    subjects.forEach((s, i) => {
        // What the pages say here about the people whom the office entered. A change has
        // the member on the other side at the subject before it, which is what shows an
        // arrival that the office did not enter. A change here and a list of this page
        // outrank that.
        const pageSays = new Map<string, PageStatement>();
        const listed = new Map<string, AttendanceStatus>();
        for (const [personId, changes] of changesAt(i + 1)) {
            if (!enteredPeople.has(personId)) continue;
            const { event } = inTimeOrder(state.get(personId) ?? 'ABSENT', changes)[0];
            pageSays.set(personId, { status: event.kind === 'ARRIVAL' ? 'ABSENT' : 'PRESENT', rawText: event.rawText });
        }
        const settled = settleEventsAt(i, s.id);
        for (const e of settled) {
            const status = e.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
            state.set(e.personId, status);
            if (!enteredPeople.has(e.personId)) continue;
            pageSays.set(e.personId, { status, rawText: e.rawText });
            changed.set(e.personId, status);
        }
        // Members out for this vote are absent on this subject only; `state` gets their own status back after it.
        const steppedOut = new Map([...state].filter(([personId]) => outForVote(personId, i)));
        for (const personId of steppedOut.keys()) {
            state.set(personId, 'ABSENT');
            if (!enteredPeople.has(personId)) continue;
            // The run has one departure, before its first subject.
            const departure = placed.findLast(p => fromAbsence(p.event) && p.event.personId === personId && p.event.kind === 'DEPARTURE' && p.effectAt <= i);
            pageSays.set(personId, { status: 'ABSENT', rawText: departure?.event.rawText });
            listed.set(personId, 'ABSENT');
        }
        const eventsHere = [...(byIndex.get(i) ?? []).map(p => p.event).filter(e => fromAbsence(e) && (e.kind === 'DEPARTURE') === steppedOut.has(e.personId)), ...settled.filter(e => !steppedOut.has(e.personId))];
        const doc = docBySubject.get(s.id);
        const pageLists = (personId: string, status: AttendanceStatus) => {
            if (!enteredPeople.has(personId)) return;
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
                if (outForThisVote.has(personId)) { state.set(personId, status); pageLists(personId, status); continue; }
                const contradicted = eventHere.get(personId);
                const rangeSentence = outByRange.get(s.id)?.get(personId);
                if (!contradicted && status === 'PRESENT' && rangeSentence !== undefined) {
                    // A range on another page puts the member out for this decision, and
                    // this page lists them present without stating the absence: the page's
                    // roll call is the state, and the disagreement is reported.
                    report({ code: 'SOURCES_DISAGREE', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision',
                        rawText: rangeSentence, params: { kind: 'statedList', status, eventKind: 'DEPARTURE', rawText: rangeSentence } });
                }
                if (contradicted && (contradicted.kind === 'ARRIVAL') !== (status === 'PRESENT')) {
                    // A departure the page states for this very item («κατά την λήψη της
                    // παρούσας απόφασης είχαν αποχωρήσει») is its more specific word on that
                    // person and outranks its roll call, as it outranks the members list. Any
                    // other change it contradicts is the page against itself: the roll call
                    // is the state and wins, and the change is reported, not overwritten.
                    if (contradicted.kind === 'DEPARTURE' && contradicted.anchorKind === 'SUBJECT' && contradicted.anchorSubjectId === s.id) continue;
                    report({ code: 'SOURCES_DISAGREE', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision',
                        rawText: contradicted.rawText, params: { kind: 'statedList', status, eventKind: contradicted.kind, rawText: contradicted.rawText } });
                }
                state.set(personId, status);
                pageLists(personId, status);
            }
        }
        // A cut list states nothing about the names it lost, so the subject replays as a
        // page with no list: the roll call and the stated changes decide.
        // Where the pages resolve no roll call, the page's own one says who was there.
        const known = rollCall.length > 0 ? state : new Map([...perPage(doc?.rollCallPresentIds, 'PRESENT'), ...perPage(doc?.rollCallAbsentIds, 'ABSENT')]);
        const cut = statesPerDecision && doc?.presentIds?.length ? listCut(doc, known, input) : null;
        if (cut && doc) report({ code: 'LIST_CUT', subjectId: s.id, decisionId: doc.decisionId, source: 'decision', params: cut });
        const listStands = statesPerDecision && !!doc?.presentIds?.length && !cut;
        if (listStands) {
            // The document's own list *is* the attendance from here on.
            // A present-only list therefore makes everyone it omits absent, which is
            // how a body that never prints an absent list reports a departure.
            const statedPresent = new Set(doc.presentIds);
            const stated = new Map<string, AttendanceStatus>();
            for (const personId of [...state.keys(), ...statedPresent, ...(doc.absentIds ?? [])]) {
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
                    if (namedByPageRollCall?.has(personId)) report(status === 'ABSENT'
                        ? { code: 'LIST_DROPS_PRESENT', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision', params: {} }
                        : { code: 'LIST_ADDS_ABSENT', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision', params: {} });
                    else if (contradicted) report({ code: 'SOURCES_DISAGREE', subjectId: s.id, personId, decisionId: doc.decisionId,
                        source: 'decision', rawText: contradicted.rawText,
                        params: { kind: 'statedList', status, eventKind: contradicted.kind, rawText: contradicted.rawText } });
                    else report({ code: 'IMPLIED_CHANGE', subjectId: s.id, personId, decisionId: doc.decisionId, source: 'decision',
                        params: { status } });
                }
                state.set(personId, status);
                pageLists(personId, status);
            }
            // A list that leaves out an entered person whom the documents name nowhere else says so of this item only.
            for (const personId of enteredPeople) {
                if (!stated.has(personId) && !notWrittenInList(personId, false, input, doc)) pageLists(personId, 'ABSENT');
            }
        } else if (assumeOpening && statesAnArrival) {
            report({ code: 'PRESENCE_UNKNOWN', subjectId: s.id, source: null, params: { reason: 'assumedOpening' } });
        }
        replayed.push({ subjectId: s.id, status: new Map(state), origin: listStands ? 'stated' : 'derived', pageSays, lastWord: new Map([...changed, ...listed]) });
        for (const [personId, status] of steppedOut) if (state.get(personId) === 'ABSENT') state.set(personId, status);
    });
    return { subjects: replayed, issues };
}
