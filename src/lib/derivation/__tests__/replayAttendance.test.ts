import { notWrittenInList, replayAttendance } from '../replayAttendance';
import type { DocumentFacts, EventRow, OrderedSubject, RollCallRow } from '../types';
import type { DecisionConventions } from '@/lib/decisionConventions';

const conv = (o: Partial<DecisionConventions> = {}): DecisionConventions => ({
    version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
    statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only',
    mayorStatedSeparately: true, provenance: { source: 'profile' }, ...o,
});
const subj = (id: string, idx: number): OrderedSubject => ({ id, name: id, agendaItemIndex: idx, nonAgendaReason: null, decisionNumber: null });
const rc = (personId: string, status: 'PRESENT' | 'ABSENT' = 'PRESENT', source: RollCallRow['source'] = 'decision'): RollCallRow => ({ personId, status, source });
const ev = (o: Partial<EventRow>): EventRow => ({ id: 'e', personId: 'p1', kind: 'DEPARTURE', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: null,
    anchorNonAgendaReason: null, anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'DURING', rawText: 'left',
    reportingDocuments: 1, totalDocuments: 1, source: 'decision', ...o });
const doc = (subjectId: string, o: Partial<DocumentFacts> = {}): DocumentFacts => ({ subjectId, decisionId: 'd-' + subjectId, voteResultPhrase: null, namedVotes: [],
    tally: null, presentIds: null, absentIds: null, rollCallPresentIds: null, rollCallAbsentIds: null, lists: { rollCallPresent: [], rollCallAbsent: [], decisionPresent: [] }, statedChanges: [], perVoteAbsences: [], nameMatches: null, unmatchedNames: [], incomplete: false, rollCallLayout: null, declaredItemNumber: null, declaredOutOfAgenda: null, mayorPresent: null, presidedById: null, presidedByName: null, actingSecretaryId: null, hasExtraction: true, statesBodyDecision: false, closingBlockCut: false, closingReadFailed: false, ...o });
const subjects = [subj('s1', 1), subj('s2', 2), subj('s3', 3)];
const present = (r: ReturnType<typeof replayAttendance>, s: string) => [...r.presentBySubject.get(s) ?? []].sort();

describe('replayAttendance', () => {
    it('replays departures and arrivals along the order', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2'), rc('p3', 'ABSENT')], conventions: conv(), mayorPersonId: null, documents: [],
            events: [ev({ personId: 'p1', anchorAgendaItemIndex: 2 }), ev({ personId: 'p3', kind: 'ARRIVAL', anchorAgendaItemIndex: 2, timing: 'AFTER' })] });
        expect(present(r, 's1')).toEqual(['p1', 'p2']); expect(present(r, 's2')).toEqual(['p2']); expect(present(r, 's3')).toEqual(['p2', 'p3']);
        expect(r.attendance.filter(a => a.subjectId === 's2')).toEqual(expect.arrayContaining([
            { subjectId: 's2', personId: 'p1', status: 'ABSENT', origin: 'derived' }, { subjectId: 's2', personId: 'p2', status: 'PRESENT', origin: 'derived' }]));
        expect(r.issues).toEqual([]);
    });
    it('a per-vote absence pair removes the member for one subject only', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ statesPerVoteAbsence: true }), mayorPersonId: null, documents: [],
            events: [ev({ id: 'a', personId: 'p1', anchorKind: 'SUBJECT', anchorSubjectId: 's2', timing: 'BEFORE' }), ev({ id: 'b', personId: 'p1', kind: 'ARRIVAL', anchorKind: 'SUBJECT', anchorSubjectId: 's2', timing: 'AFTER' })] });
        expect(present(r, 's1')).toEqual(['p1', 'p2']); expect(present(r, 's2')).toEqual(['p2']); expect(present(r, 's3')).toEqual(['p1', 'p2']);
    });
    it('the mayor is walked but never emitted', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('mayor')], conventions: conv(), mayorPersonId: 'mayor', documents: [], events: [ev({ personId: 'mayor', anchorAgendaItemIndex: 3 })] });
        expect(r.attendance.some(a => a.personId === 'mayor')).toBe(false);
        expect(present(r, 's3')).toEqual(['p1']);
    });
    it('under a per-decision roll call each document\'s own ΠΑΡΟΝΤΕΣ is its item\'s state, and no change is implied', () => {
        // Argos ΔΣ 3/12/2025: items 1–2 print Μπουλούκος under ΑΠΟΝΤΕΣ, items 3–5 under ΠΑΡΟΝΤΕΣ («στην αρχή του παρόντος θέματος προσήλθε»).
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ presentListMeaning: 'per_decision' }), mayorPersonId: null, events: [],
            documents: [doc('s1', { rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'] }), doc('s2', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] }), doc('s3', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] })] });
        expect(present(r, 's1')).toEqual(['p1']); expect(present(r, 's2')).toEqual(['p1', 'p2']); expect(present(r, 's3')).toEqual(['p1', 'p2']);
        expect(r.issues).toEqual([]);
    });
    it('a departure the page states for its own item outranks its per-decision roll call for that person', () => {
        // Argos ΔΣ 3/12/2025: ΠΑΡΟΝΤΕΣ lists four members that «κατά την λήψη της παρούσας απόφασης είχαν αποχωρήσει».
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ presentListMeaning: 'per_decision' }), mayorPersonId: null,
            events: [ev({ personId: 'p2', kind: 'DEPARTURE', anchorKind: 'SUBJECT', anchorSubjectId: 's2', timing: 'BEFORE', rawText: 'είχαν αποχωρήσει' })],
            documents: [doc('s1', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] }), doc('s2', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] })] });
        expect(present(r, 's2')).toEqual(['p1']);
        expect(r.issues).toEqual([]);
    });
    it('any other change a per-decision roll call contradicts is overridden and reported', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ presentListMeaning: 'per_decision' }), mayorPersonId: null,
            events: [ev({ personId: 'p2', kind: 'DEPARTURE', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: 2, timing: 'DURING', rawText: 'αποχώρησε κατά το 2ο θέμα' })],
            documents: [doc('s1', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] }), doc('s2', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] })] });
        expect(present(r, 's2')).toEqual(['p1', 'p2']);
        expect(r.issues).toEqual([expect.objectContaining({ code: 'SOURCES_DISAGREE', subjectId: 's2', personId: 'p2',
            params: expect.objectContaining({ kind: 'statedList', status: 'PRESENT', eventKind: 'DEPARTURE' }) })]);
    });
    it('a per-decision roll call that lists a member a range from another page puts out of the room is reported', () => {
        // The page of decision 31 states «Εκτός αιθούσης στις με αρ. 31 – 33» for p2. The page of decision 32
        // does not state the absence and lists p2 under ΠΑΡΟΝΤΕΣ: its roll call stands, and the two pages disagree.
        const numbered = ['31', '32', '33'].map((decisionNumber, i) => ({ ...subj(`s${i + 1}`, i + 1), decisionNumber }));
        const range = { personId: 'p2', decisionNumberFrom: '31', decisionNumberTo: '33', rawText: 'Εκτός αιθούσης στις με αρ. 31 – 33' };
        const r = replayAttendance({ subjects: numbered, rollCall: [rc('p1'), rc('p2')], conventions: conv({ presentListMeaning: 'per_decision' }), mayorPersonId: null,
            events: [ev({ personId: 'p2', kind: 'DEPARTURE', anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '31', timing: 'BEFORE', rawText: range.rawText })],
            documents: [
                doc('s1', { rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'], perVoteAbsences: [range] }),
                doc('s2', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [] }),
                doc('s3', { rollCallPresentIds: ['p1'], rollCallAbsentIds: [], perVoteAbsences: [range] }),
            ] });
        expect(present(r, 's2')).toEqual(['p1', 'p2']);
        expect(r.issues).toEqual([expect.objectContaining({ code: 'SOURCES_DISAGREE', subjectId: 's2', personId: 'p2', decisionId: 'd-s2',
            params: { kind: 'statedList', status: 'PRESENT', eventKind: 'DEPARTURE', rawText: range.rawText } })]);
    });
    it('a person a per-decision page names under both headings is absent for that page\'s subject', () => {
        // As resolveRollCall seeds the opening roll call.
        const r = replayAttendance({ subjects, rollCall: [rc('a'), rc('b')], conventions: conv({ presentListMeaning: 'per_decision' }), mayorPersonId: null, events: [],
            documents: [doc('s1', { rollCallPresentIds: ['a', 'b'], rollCallAbsentIds: [] }), doc('s2', { rollCallPresentIds: ['a', 'b'], rollCallAbsentIds: ['b'] })] });
        expect(present(r, 's1')).toEqual(['a', 'b']);
        expect(present(r, 's2')).toEqual(['a']);
        expect(r.attendance.filter(x => x.subjectId === 's2' && x.personId === 'b')).toEqual([{ subjectId: 's2', personId: 'b', status: 'ABSENT', origin: 'derived' }]);
    });
    it('a subject without a document keeps the state of the last one read, under a per-decision roll call', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ presentListMeaning: 'per_decision' }), mayorPersonId: null, events: [],
            documents: [doc('s1', { rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'] })] });
        expect(present(r, 's2')).toEqual(['p1']);
    });
    it('a per-decision roll call and a stated list on the same page are cross-checked, each direction its own code', () => {
        const conventions = conv({ presentListMeaning: 'per_decision', statesPerDecisionAttendance: true, rollCallLayout: 'present_only' });
        const dropped = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions, mayorPersonId: null, events: [],
            documents: [doc('s1', { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [], presentIds: ['p1'] })] });
        expect(present(dropped, 's1')).toEqual(['p1']);                        // the list still wins for its subject
        expect(dropped.issues).toEqual([expect.objectContaining({ code: 'LIST_DROPS_PRESENT', subjectId: 's1', personId: 'p2' })]);

        // The list dropping a member the roll call has is the list knowing more,
        // and an `info`. The list adding one the roll call has absent is how a
        // misread ΑΠΟΧΩΡΗΣΑΝΤΕΣ column shows up, and a `warning`. Two severities
        // are two codes, because severity follows the code.
        const added = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions, mayorPersonId: null, events: [],
            documents: [doc('s1', { rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'], presentIds: ['p1', 'p2'] })] });
        expect(present(added, 's1')).toEqual(['p1', 'p2']);
        expect(added.issues).toEqual([expect.objectContaining({ code: 'LIST_ADDS_ABSENT', subjectId: 's1', personId: 'p2' })]);
    });
    it('the two list codes speak for the page\'s roll call only about members it names', () => {
        // The page's ΠΑΡΟΝΤΕΣ names p1 alone; p2 is present from the opening roll
        // call. Saying «the document's roll call has this member present» of p2
        // would quote a statement the page never made.
        const conventions = conv({ presentListMeaning: 'per_decision', statesPerDecisionAttendance: true, rollCallLayout: 'present_only' });
        const implied = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions, mayorPersonId: null, events: [],
            documents: [doc('s1', { rollCallPresentIds: ['p1'], rollCallAbsentIds: [], presentIds: ['p1'] })] });
        expect(present(implied, 's1')).toEqual(['p1']);
        expect(implied.issues).toEqual([expect.objectContaining({ code: 'IMPLIED_CHANGE', subjectId: 's1', personId: 'p2' })]);

        const stated = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2', 'ABSENT')], conventions, mayorPersonId: null,
            events: [ev({ personId: 'p2', kind: 'ARRIVAL', anchorAgendaItemIndex: 1, timing: 'BEFORE', rawText: 'προσήλθε' })],
            documents: [doc('s1', { rollCallPresentIds: ['p1'], rollCallAbsentIds: [], presentIds: ['p1'] })] });
        expect(stated.issues).toEqual([expect.objectContaining({ code: 'SOURCES_DISAGREE', subjectId: 's1', personId: 'p2',
            params: expect.objectContaining({ kind: 'statedList', eventKind: 'ARRIVAL', rawText: 'προσήλθε' }) })]);
    });
    it('a stated per-decision list wins, resets the state, and records the implied change', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2'), rc('p3')], conventions: conv({ statesPerDecisionAttendance: true }), mayorPersonId: null, events: [],
            documents: [doc('s2', { presentIds: ['p1', 'p2'], absentIds: ['p3'] })] });
        expect(present(r, 's1')).toEqual(['p1', 'p2', 'p3']);
        expect(present(r, 's2')).toEqual(['p1', 'p2']);
        expect(present(r, 's3')).toEqual(['p1', 'p2']);                       // reset carries forward
        expect(r.attendance.find(a => a.subjectId === 's2' && a.personId === 'p3')).toMatchObject({ status: 'ABSENT', origin: 'stated' });
        expect(r.issues).toEqual([expect.objectContaining({ code: 'IMPLIED_CHANGE', subjectId: 's2', personId: 'p3', decisionId: 'd-s2' })]);
    });
    it('a per-decision list that omits the mayor does not turn them absent', () => {
        // ΤΑ ΜΕΛΗ is the members' list: it leaves the mayor out, so their
        // absence from it states nothing and implies no change.
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('mayor')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: 'mayor', events: [], documents: [doc('s2', { presentIds: ['p1'] })] });
        expect(r.issues).toEqual([]);
        expect(r.attendance.some(a => a.personId === 'mayor')).toBe(false);
    });
    it("a council's per-decision list is not read either way about its own mayor, even where it names them", () => {
        // Vrilissia ΔΣ: the mayor sits on the council, and ΤΑ ΜΕΛΗ never speaks for
        // them either way — not their absence from it, and not their being named.
        const withoutMayor = replayAttendance({ subjects, rollCall: [rc('p1'), rc('mayor')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: 'mayor', events: [], documents: [doc('s2', { presentIds: ['p1'] })] });
        expect(withoutMayor.issues).toEqual([]);
        const withMayor = replayAttendance({ subjects, rollCall: [rc('p1'), rc('mayor', 'ABSENT')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: 'mayor', events: [], documents: [doc('s2', { presentIds: ['p1', 'mayor'] })] });
        expect(withMayor.issues).toEqual([]);
        expect(withMayor.attendance.some(a => a.personId === 'mayor')).toBe(false);
    });
    it('a per-decision list that omits whoever presides does not turn them absent', () => {
        // ΤΑ ΜΕΛΗ lists the members; the president signs apart from it (Chalandri, Argos, Papagos ΔΣ: in the roll call, in no list).
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2'), rc('pres')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: null, presidentPersonId: 'pres', events: [], documents: [doc('s2', { presentIds: ['p1'] })] });
        expect(present(r, 's2')).toEqual(['p1', 'pres']);                    // p2 is out by the list; the president is not judged by it
        expect(r.issues).toEqual([expect.objectContaining({ code: 'IMPLIED_CHANGE', personId: 'p2' })]);
    });
    it('the member a document says presided is exempt the same way, and a president absent from the start stays absent', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('vice'), rc('pres', 'ABSENT')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: null, presidentPersonId: 'pres', events: [], documents: [doc('s2', { presentIds: ['p1'], presidedById: 'vice' })] });
        expect(present(r, 's2')).toEqual(['p1', 'vice']);
        expect(r.issues).toEqual([]);
    });
    it('where the list leaves the secretary out too, the secretary is not judged by it; elsewhere they are', () => {
        // Papagos ΔΣ 23/6/2026 item 8: roll call 25, ΤΑ ΜΕΛΗ 23, nobody stated absent — the two missing are the president and the secretary.
        const run = (secretaryPersonId: string | null) => replayAttendance({ subjects, rollCall: [rc('p1'), rc('sec'), rc('pres')],
            conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }), mayorPersonId: null, presidentPersonId: 'pres', secretaryPersonId,
            events: [], documents: [doc('s2', { presentIds: ['p1'] })] });
        expect(present(run('sec'), 's2')).toEqual(['p1', 'pres', 'sec']);
        expect(present(run(null), 's2')).toEqual(['p1', 'pres']);             // Argos ΔΣ lists its secretary: omitted there means gone
    });
    it('the member a document says kept the minutes is left out of the list the way the secretary is', () => {
        // Papagos ΔΣ 30/7/2026: «Η εκτελούσα χρέη Γραμματέα Αικατερίνη Γκούμα», the elected secretary away.
        const run = (secretaryPersonId: string | null) => replayAttendance({ subjects, rollCall: [rc('p1'), rc('acting'), rc('pres')],
            conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }), mayorPersonId: null, presidentPersonId: 'pres', secretaryPersonId,
            events: [], documents: [doc('s2', { presentIds: ['p1'], actingSecretaryId: 'acting' })] });
        expect(present(run('sec'), 's2')).toEqual(['acting', 'p1', 'pres']);
        expect(present(run(null), 's2')).toEqual(['p1', 'pres']);              // a body that writes its secretary in writes the acting one in too
    });
    it('a stated departure still takes the president out, list or no list', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('pres')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: null, presidentPersonId: 'pres', events: [ev({ personId: 'pres', anchorAgendaItemIndex: 2, timing: 'BEFORE' })], documents: [doc('s2', { presentIds: ['p1'] })] });
        expect(present(r, 's2')).toEqual(['p1']);
    });
    it('a stated list that agrees with a stated event raises nothing', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ statesPerDecisionAttendance: true }), mayorPersonId: null,
            events: [ev({ personId: 'p2', anchorAgendaItemIndex: 2 })], documents: [doc('s2', { presentIds: ['p1'], absentIds: ['p2'] })] });
        expect(r.issues).toEqual([]);
    });
    it('a present-only list makes the members it omits absent', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ statesPerDecisionAttendance: true, rollCallLayout: 'present_only' }),
            mayorPersonId: null, events: [], documents: [doc('s2', { presentIds: ['p1'], absentIds: null })] });
        expect(present(r, 's1')).toEqual(['p1', 'p2']);
        expect(present(r, 's2')).toEqual(['p1']);
        expect(present(r, 's3')).toEqual(['p1']);                             // the reset carries forward
        expect(r.attendance.find(a => a.subjectId === 's2' && a.personId === 'p2')).toMatchObject({ status: 'ABSENT', origin: 'stated' });
        expect(r.issues).toEqual([expect.objectContaining({ code: 'IMPLIED_CHANGE', subjectId: 's2', personId: 'p2' })]);
    });
    it('a stated list that contradicts a stated event wins, and says so', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ statesPerDecisionAttendance: true }), mayorPersonId: null,
            events: [ev({ personId: 'p2', anchorAgendaItemIndex: 2, rawText: 'αποχώρησε ο κ. Β' })],
            documents: [doc('s2', { presentIds: ['p1', 'p2'], absentIds: [] })] });
        expect(present(r, 's2')).toEqual(['p1', 'p2']);
        expect(r.issues).toEqual([expect.objectContaining({ code: 'SOURCES_DISAGREE', subjectId: 's2', personId: 'p2', decisionId: 'd-s2', rawText: 'αποχώρησε ο κ. Β' })]);
    });
    it('two roll-call rows that disagree resolve by source precedence', () => {
        // The pages resolve to one row per person and no other source writes a
        // roll call yet, so the disagreement has no message to report it by.
        const r = replayAttendance({ subjects, rollCall: [rc('p1', 'ABSENT', 'decision'), rc('p1', 'PRESENT', 'manual'), rc('p2'), rc('p2')],
            conventions: conv(), mayorPersonId: null, events: [], documents: [] });
        expect(present(r, 's1')).toEqual(['p1', 'p2']);
        expect(r.issues).toEqual([]);
    });
    it('a person known only from an event still gets a row for every subject', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1')], conventions: conv(), mayorPersonId: null, documents: [],
            events: [ev({ personId: 'pX', kind: 'ARRIVAL', anchorAgendaItemIndex: 2 })] });
        for (const s of ['s1', 's2', 's3']) expect(r.attendance.filter(a => a.subjectId === s).map(a => a.personId).sort()).toEqual(['p1', 'pX']);
        expect(r.attendance.find(a => a.subjectId === 's1' && a.personId === 'pX')).toMatchObject({ status: 'ABSENT' });
        expect(present(r, 's2')).toEqual(['p1', 'pX']);
    });
    it('a cumulative present list puts a late arriver in the room at their arrival, not from the start', () => {
        const events = [ev({ personId: 'p2', kind: 'ARRIVAL', anchorAgendaItemIndex: 3 })];
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ presentListMeaning: 'cumulative' }), mayorPersonId: null, documents: [], events });
        expect(present(r, 's1')).toEqual(['p1']); expect(present(r, 's2')).toEqual(['p1']); expect(present(r, 's3')).toEqual(['p1', 'p2']);
        const opening = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv(), mayorPersonId: null, documents: [], events });
        expect(present(opening, 's1')).toEqual(['p1', 'p2']);                 // an opening list is taken as it stands
    });
    it('an arrival and a departure at the same point resolve by precedence and report it', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv(), mayorPersonId: null, documents: [], events: [
            ev({ id: 'a', personId: 'p1', anchorAgendaItemIndex: 2, rawText: 'αποχώρησε' }),
            ev({ id: 'b', personId: 'p1', kind: 'ARRIVAL', anchorAgendaItemIndex: 2, rawText: 'προσήλθε', source: 'manual' }),
        ] });
        expect(present(r, 's2')).toEqual(['p1', 'p2']);                       // manual wins
        expect(r.issues).toEqual([expect.objectContaining({ code: 'SOURCES_DISAGREE', subjectId: 's2', personId: 'p1', source: 'manual' })]);
    });
    it('consecutive per-vote absences keep the member out: back after N and out before N+1 are two documents, not a contradiction', () => {
        // Orestiada ΔΣ 23/3/2026: items 3 and 4 each print «Κατά την διάρκεια της ψήφισης του θέματος απουσίαζαν…» naming the same member.
        const pair = (subjectId: string): EventRow[] => [
            ev({ id: `${subjectId}-out`, personId: 'p1', anchorKind: 'SUBJECT', anchorSubjectId: subjectId, timing: 'BEFORE' }),
            ev({ id: `${subjectId}-back`, personId: 'p1', kind: 'ARRIVAL', anchorKind: 'SUBJECT', anchorSubjectId: subjectId, timing: 'AFTER' })];
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2')], conventions: conv({ statesPerVoteAbsence: true }), mayorPersonId: null, documents: [],
            events: [...pair('s1'), ...pair('s2')] });
        expect(present(r, 's1')).toEqual(['p2']); expect(present(r, 's2')).toEqual(['p2']); expect(present(r, 's3')).toEqual(['p1', 'p2']);
        expect(r.issues).toEqual([]);
    });
    describe('an arrival and a departure that the decisions pin to the same item', () => {
        const cameAndWent = (order: Array<'ARRIVAL' | 'DEPARTURE'>) => order.map(kind => ev({ id: kind, personId: 'p1', kind, anchorAgendaItemIndex: 2 }));
        const replay = (rollCall: RollCallRow[], events: EventRow[]) =>
            replayAttendance({ subjects, rollCall, conventions: conv(), mayorPersonId: null, documents: [], events });
        const orders = [[['ARRIVAL', 'DEPARTURE']], [['DEPARTURE', 'ARRIVAL']]] as Array<[Array<'ARRIVAL' | 'DEPARTURE'>]>;

        it.each(orders)('a member who was absent came and left, stated as %j', order => {
            const r = replay([rc('p1', 'ABSENT'), rc('p2')], cameAndWent(order));
            for (const s of ['s1', 's2', 's3']) expect(present(r, s)).toEqual(['p2']);
            expect(r.issues).toEqual([]);
        });
        it.each(orders)('a member whom the roll call does not name came and left, stated as %j', order => {
            const r = replay([rc('p2')], cameAndWent(order));
            for (const s of ['s1', 's2', 's3']) expect(present(r, s)).toEqual(['p2']);
            expect(r.issues).toEqual([]);
        });
        it.each(orders)('a member who was present left and came back, stated as %j', order => {
            const r = replay([rc('p1'), rc('p2')], cameAndWent(order));
            for (const s of ['s1', 's2', 's3']) expect(present(r, s)).toEqual(['p1', 'p2']);
            expect(r.issues).toEqual([]);
        });
        it('a member whom the roll call does not name, who left after one item and came back during the next, was present before', () => {
            const r = replay([rc('p2')], [ev({ id: 'out', personId: 'p1', anchorAgendaItemIndex: 1, timing: 'AFTER' }),
                ev({ id: 'back', personId: 'p1', kind: 'ARRIVAL', anchorAgendaItemIndex: 2 })]);
            expect(present(r, 's1')).toEqual(['p1', 'p2']);
        });
        // Vrilissia ΔΣ 21/10/2026: «προσήλθε κατά τη συζήτηση του 3ου θέματος», «αποχώρησε πριν την ψήφιση του 3ου θέματος».
        const arrival = ev({ id: 'in', personId: 'p1', kind: 'ARRIVAL', anchorAgendaItemIndex: 2, rawText: 'came' });
        const beforeVote = ev({ id: 'out', personId: 'p1', anchorAgendaItemIndex: 2, timing: 'BEFORE' });
        const cameAfterItem1 = ev({ id: 'in', personId: 'p1', kind: 'ARRIVAL', anchorAgendaItemIndex: 1, timing: 'AFTER' });
        const leftDuring = ev({ id: 'out', personId: 'p1', anchorAgendaItemIndex: 2 });
        it.each([
            ['arrived during the item and left before its vote', [arrival, beforeVote]],
            ['the same, with the departure stated first', [beforeVote, arrival]],
            ['arrived after the item before and left during this one', [cameAfterItem1, leftDuring]],
            ['the same, with the departure stated first', [leftDuring, cameAfterItem1]],
        ])('a member who was out is out for the item and after it: %s', (_, events) => {
            for (const rollCall of [[rc('p1', 'ABSENT'), rc('p2')], [rc('p2')]]) {
                const r = replay(rollCall, events);
                for (const s of ['s1', 's2', 's3']) expect(present(r, s)).toEqual(['p2']);
                expect(r.issues).toEqual([]);
            }
        });
        it('a member who was present, left before the item and came back during it, is present, whichever is stated first', () => {
            for (const events of [[beforeVote, arrival], [arrival, beforeVote]]) {
                const r = replay([rc('p1'), rc('p2')], events);
                for (const s of ['s1', 's2', 's3']) expect(present(r, s)).toEqual(['p1', 'p2']);
                expect(r.issues).toEqual([]);
            }
        });
        it('a pair whose order the state does not allow is still a disagreement', () => {
            // Out before, yet «left after item 1, came during item 2»: the roll call or a change is wrong.
            const r = replay([rc('p1', 'ABSENT'), rc('p2')], [ev({ id: 'out', personId: 'p1', anchorAgendaItemIndex: 1, timing: 'AFTER' }), arrival]);
            expect(r.issues).toEqual([expect.objectContaining({ code: 'SOURCES_DISAGREE', subjectId: 's2', personId: 'p1' })]);
        });
        it('the state before the item includes earlier changes', () => {
            const r = replay([rc('p1'), rc('p2')], [ev({ id: 'left', personId: 'p1', anchorAgendaItemIndex: 1 }), ...cameAndWent(['ARRIVAL', 'DEPARTURE'])]);
            for (const s of ['s1', 's2', 's3']) expect(present(r, s)).toEqual(['p2']);
        });
    });
    it('a departure at session end affects nothing', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1')], conventions: conv(), mayorPersonId: null, documents: [],
            events: [ev({ personId: 'p1', anchorKind: 'SESSION_END', timing: null })] });
        expect(present(r, 's1')).toEqual(['p1']); expect(present(r, 's2')).toEqual(['p1']); expect(present(r, 's3')).toEqual(['p1']);
        expect(r.issues).toEqual([]);
    });
    it('unknown present-list meaning is replayed as an opening roll call', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1')], conventions: conv({ presentListMeaning: 'unknown' }), mayorPersonId: null, events: [], documents: [] });
        expect(present(r, 's1')).toEqual(['p1']);
        expect(r.attendance.every(a => a.origin === 'derived')).toBe(true);
    });
    // The two meanings seed arrivals differently and agree on everything else, so
    // with no arrival stated the assumption cannot have changed a row.
    it('says nothing about an unsettled meaning when the meeting states no arrival', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1')], conventions: conv({ presentListMeaning: 'unknown' }), mayorPersonId: null, events: [], documents: [] });
        expect(r.issues).toEqual([]);
    });
    it('flags every subject once an arrival makes the meaning decide the answer', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1')], conventions: conv({ presentListMeaning: 'unknown' }), mayorPersonId: null, documents: [],
            events: [ev({ personId: 'p2', kind: 'ARRIVAL', anchorAgendaItemIndex: 2, rawText: 'προσήλθε' })] });
        expect(r.issues.map(i => i.code)).toEqual(['PRESENCE_UNKNOWN', 'PRESENCE_UNKNOWN', 'PRESENCE_UNKNOWN']);
    });
    it('no roll call yields nothing, and leaves saying why to the write step', () => {
        // `derivationSkipIssue` refuses such a meeting before the replay runs.
        const r = replayAttendance({ subjects, rollCall: [], conventions: conv(), mayorPersonId: null, events: [], documents: [] });
        expect(r.attendance).toEqual([]); expect(r.issues).toEqual([]);
    });
    it('replays an unknown meaning with no per-decision list as an opening roll call, on every subject', () => {
        const r = replayAttendance({ subjects, rollCall: [rc('p1'), rc('p2', 'ABSENT')], conventions: conv({ presentListMeaning: 'unknown', statesPerDecisionAttendance: false }),
            mayorPersonId: null, documents: [], events: [ev({ personId: 'p2', kind: 'ARRIVAL', anchorAgendaItemIndex: 2, rawText: 'προσήλθε' })] });
        expect(present(r, 's1')).toEqual(['p1']); expect(present(r, 's2')).toEqual(['p1', 'p2']);
        expect(r.issues.map(i => i.params)).toEqual([{ reason: 'assumedOpening' }, { reason: 'assumedOpening' }, { reason: 'assumedOpening' }]);
    });
    it("does not judge the mayor by a committee's member list where the mayor is stated separately", () => {
        const out = replayAttendance({
            subjects: [subj('s1', 1)], rollCall: [rc('p1'), rc('mayor')], events: [],
            documents: [doc('s1', { presentIds: ['p1'] })],
            conventions: conv({ statesPerDecisionAttendance: true, mayorStatedSeparately: true }),
            mayorPersonId: null, cityMayorPersonId: 'mayor', presidentPersonId: null, secretaryPersonId: null,
        });
        expect(out.attendance.find(a => a.personId === 'mayor')).toMatchObject({ status: 'PRESENT' });
        expect(out.issues.filter(i => i.personId === 'mayor')).toEqual([]);
    });
});

describe('a member list the reader cut', () => {
    // Argos ΔΣ 3/12/2025, decision 359/2025 (62ΟΒΩΨΔ-Ε7Π): ΤΑ ΜΕΛΗ runs from page 5 onto page 6, and the reader
    // stopped at page 5 with names 1–13. The page's roll call has the president and 20 members present, and the
    // page names four members ΚΑΤΑ and one ΠΑΡΩΝ, all five among the lost names 14–20.
    const members = Array.from({ length: 20 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`);
    const argos = conv({ presentListMeaning: 'per_decision', statesPerDecisionAttendance: true });
    const pageRollCall = { rollCallPresentIds: ['pres', ...members], rollCallAbsentIds: [] };
    const dissent: DocumentFacts['namedVotes'] = [
        ...['m15', 'm16', 'm17', 'm18'].map(personId => ({ personId, vote: 'AGAINST' as const })), { personId: 'm19', vote: 'PRESENT' },
    ];
    const run = (documents: DocumentFacts[], events: EventRow[] = []) =>
        replayAttendance({ subjects: [subj('s1', 1), subj('s2', 2)], rollCall: [rc('pres'), ...members.map(m => rc(m))], events, documents,
            conventions: argos, mayorPersonId: 'mayor', presidentPersonId: 'pres' });

    it('uses the roll call and the stated changes for the subject, and says once that the list is cut', () => {
        const r = run([
            doc('s1', { ...pageRollCall, presentIds: members.slice(0, 13), namedVotes: dissent }),
            doc('s2', { ...pageRollCall, presentIds: members }),
        ]);
        expect(present(r, 's1')).toEqual(['pres', ...members].sort());
        expect(r.attendance.filter(a => a.subjectId === 's1').every(a => a.origin === 'derived')).toBe(true);
        expect(r.issues).toEqual([{ code: 'LIST_CUT', subjectId: 's1', decisionId: 'd-s1', source: 'decision', params: { listed: 13, expected: 20, voters: 5 } }]);
        // The next page's own list still decides its own subject.
        expect(present(r, 's2')).toEqual(['pres', ...members].sort());
        expect(r.attendance.filter(a => a.subjectId === 's2').every(a => a.origin === 'stated')).toBe(true);
    });
    it('keeps a departure the page states for its own subject', () => {
        const r = run([doc('s1', { ...pageRollCall, presentIds: members.slice(0, 13), namedVotes: dissent })],
            [ev({ personId: 'm02', kind: 'DEPARTURE', anchorKind: 'SUBJECT', anchorSubjectId: 's1', timing: 'BEFORE', rawText: 'είχε αποχωρήσει' })]);
        expect(present(r, 's1')).toEqual(['pres', ...members.filter(m => m !== 'm02')].sort());
        expect(r.issues.map(i => i.code)).toEqual(['LIST_CUT']);
    });
    it('does not read a member named ΑΠΟΧΗ outside the list as a cut: the clerk leaves them out', () => {
        // Chalandri ΔΣ 136/2026 (ΨΜΒΣΩΗΔ-ΕΛ4), read whole: «Οι κ.κ. Δ. Χριστουλάκης και Α. Τσιαμπάς απείχαν από την
        // ψηφοφορία», and ΤΑ ΜΕΛΗ names neither of them.
        const r = replayAttendance({ subjects: [subj('s1', 1)], rollCall: ['p1', 'p2', 'p3', 'p4'].map(p => rc(p)), events: [],
            conventions: conv({ statesPerDecisionAttendance: true }), mayorPersonId: null,
            documents: [doc('s1', { rollCallPresentIds: ['p1', 'p2', 'p3', 'p4'], rollCallAbsentIds: [], presentIds: ['p1', 'p2'],
                namedVotes: [{ personId: 'p3', vote: 'DID_NOT_VOTE' }, { personId: 'p4', vote: 'DID_NOT_VOTE' }] })] });
        expect(present(r, 's1')).toEqual(['p1', 'p2']);
        expect(r.issues.map(i => i.code)).toEqual(['IMPLIED_CHANGE', 'IMPLIED_CHANGE']);
    });
    it("does not read a voter outside the list as a cut when the page's own roll call has them absent", () => {
        // Vrilissia ΔΣ 70/2026 (9Ο6ΒΩ9Ρ-Τ5Β), the election of the presidium: the reader names Χαντζάρα FOR, but the
        // page prints her under Απόντες and says she «προσήλθε μετά το πέρας της διαδικασίας για την ανάδειξη του
        // Προεδρείου». The list agrees with the roll call, so the vote is the misread, although the replay placed her
        // arrival before the subject.
        const r = replayAttendance({ subjects: [subj('s1', 1)], rollCall: [rc('p1'), rc('p2'), rc('p3'), rc('p4', 'ABSENT')],
            events: [ev({ personId: 'p4', kind: 'ARRIVAL', anchorKind: 'PHASE', anchorPhase: 'PRE_AGENDA', timing: 'AFTER', rawText: 'προσήλθε' })],
            conventions: conv({ statesPerDecisionAttendance: true }), mayorPersonId: null,
            documents: [doc('s1', { rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: ['p4'], presentIds: ['p1', 'p2', 'p3'],
                namedVotes: [{ personId: 'p4', vote: 'FOR' }] })] });
        expect(present(r, 's1')).toEqual(['p1', 'p2', 'p3']);
        expect(r.issues.map(i => i.code)).not.toContain('LIST_CUT');
    });
});

describe('notWrittenInList', () => {
    // The one place the exemption is written: a caller that asks it about a
    // person the list leaves out must get what the replay itself derives.
    const ctx = (o: Partial<{ mayorPersonId: string | null; presidentPersonId: string | null; secretaryPersonId: string | null; conventions: ReturnType<typeof conv> | null; cityMayorPersonId: string | null }> = {}) =>
        ({ mayorPersonId: null, presidentPersonId: null, secretaryPersonId: null, conventions: conv(), cityMayorPersonId: null, ...o });
    const facts = (o: Partial<{ presidedById: string | null; actingSecretaryId: string | null }> = {}) => ({ presidedById: null, actingSecretaryId: null, ...o });

    it("the body's own mayor is exempt even where the list names them present", () => {
        expect(notWrittenInList('mayor', false, ctx({ mayorPersonId: 'mayor' }), facts())).toBe(true);
        expect(notWrittenInList('mayor', true, ctx({ mayorPersonId: 'mayor' }), facts())).toBe(true);
    });
    it('the president, whoever presided, and the secretary are exempt only where the list omits them', () => {
        expect(notWrittenInList('pres', false, ctx({ presidentPersonId: 'pres' }), facts())).toBe(true);
        expect(notWrittenInList('pres', true, ctx({ presidentPersonId: 'pres' }), facts())).toBe(false);
        expect(notWrittenInList('vice', false, ctx(), facts({ presidedById: 'vice' }))).toBe(true);
        expect(notWrittenInList('sec', false, ctx({ secretaryPersonId: 'sec' }), facts())).toBe(true);
        // The elected secretary stays exempt even on the page where someone else acted for them.
        expect(notWrittenInList('sec', false, ctx({ secretaryPersonId: 'sec' }), facts({ actingSecretaryId: 'acting' }))).toBe(true);
        expect(notWrittenInList('acting', false, ctx({ secretaryPersonId: 'sec' }), facts({ actingSecretaryId: 'acting' }))).toBe(true);
        // With no `listOmitsSecretary` rule (secretaryPersonId null), nobody stands in for one either.
        expect(notWrittenInList('acting', false, ctx({ secretaryPersonId: null }), facts({ actingSecretaryId: 'acting' }))).toBe(false);
    });
    it("the city's mayor is exempt only where the body states them apart, and only where the list omits them", () => {
        expect(notWrittenInList('mayor', false, ctx({ cityMayorPersonId: 'mayor', conventions: conv({ mayorStatedSeparately: true }) }), facts())).toBe(true);
        expect(notWrittenInList('mayor', false, ctx({ cityMayorPersonId: 'mayor', conventions: conv({ mayorStatedSeparately: false }) }), facts())).toBe(false);
    });
    it('anyone else is judged by the list', () => {
        expect(notWrittenInList('p1', false, ctx(), facts())).toBe(false);
    });
});
