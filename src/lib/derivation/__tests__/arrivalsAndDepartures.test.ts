/**
 * Every way a member can arrive and leave around neighbouring items, against the
 * attendance that is true by construction. A case is a real course of events: the
 * member's moves at the moments of a three-item session. The test writes the
 * statements a clerk would print for it, derives them, and compares the result.
 * Where two courses of events give the same statements, either result is accepted.
 */
import { deriveMeetingFacts } from '../deriveMeetingFacts';
import type { DerivationInput, DocumentFacts, OrderedSubject, StatedChange } from '../types';
import type { DecisionConventions } from '@/lib/decisionConventions';

const ITEMS = 3;
const MAX_MOVES = 3;
const subjects: OrderedSubject[] = Array.from({ length: ITEMS }, (_, i) => ({
    id: `s${i + 1}`, name: `s${i + 1}`, agendaItemIndex: i + 1, nonAgendaReason: null, decisionNumber: `${101 + i}/2026`,
}));

type Anchor = 'AGENDA_ITEM' | 'DECISION_NUMBER' | 'SUBJECT';
type List = 'opening' | 'cumulative' | 'unnamed';
/** `between` is after the vote on `item` and before the next item; `beforeVote` is after the discussion. */
interface Moment { item: number; at: 'between' | 'during' | 'beforeVote' }
interface Course { present: boolean; moves: Moment[] }
type Statement = Pick<StatedChange, 'kind' | 'timing'> & { item: number };

const moments: Moment[] = [{ item: 0, at: 'between' }, ...subjects.flatMap((_, i): Moment[] =>
    [{ item: i + 1, at: 'during' }, { item: i + 1, at: 'beforeVote' }, { item: i + 1, at: 'between' }])];

function courses(): Course[] {
    const all: Course[] = [];
    const extend = (present: boolean, moves: Moment[], from: number) => {
        all.push({ present, moves });
        if (moves.length < MAX_MOVES) for (let i = from; i < moments.length; i++) extend(present, [...moves, moments[i]], i);
    };
    extend(true, [], 0);
    extend(false, [], 0);
    return all;
}

/** Who is there for the vote on each item: `P` or `A` per item. */
const truth = ({ present, moves }: Course) => subjects.map((_, i) =>
    (moves.filter(m => m.item <= i || (m.item === i + 1 && m.at !== 'between')).length % 2 === 0) === present ? 'P' : 'A').join('');

/** The ways a clerk can write each move: «after item 1» and «before item 2» are one moment. */
function statements({ present, moves }: Course): Statement[][] {
    return moves.reduce<Statement[][]>((written, m, n) => {
        const kind = (n % 2 === 0) === present ? 'DEPARTURE' as const : 'ARRIVAL' as const;
        const ways: Statement[] = m.at === 'during' ? [{ kind, item: m.item, timing: 'DURING' }]
            : m.at === 'beforeVote' ? [{ kind, item: m.item, timing: 'BEFORE' }]
            : [...(m.item > 0 ? [{ kind, item: m.item, timing: 'AFTER' as const }] : []), ...(m.item < ITEMS ? [{ kind, item: m.item + 1, timing: 'BEFORE' as const }] : [])];
        return written.flatMap(w => ways.map(way => [...w, way]));
    }, [[]]);
}

const change = (s: Statement, anchor: Anchor): StatedChange => ({
    personId: 'x', kind: s.kind, timing: s.timing, anchorKind: anchor, anchorNonAgendaReason: null, anchorPhase: null,
    anchorAgendaItemIndex: anchor === 'AGENDA_ITEM' ? s.item : null, anchorDecisionNumber: anchor === 'DECISION_NUMBER' ? `${100 + s.item}` : null,
    anchorSubjectId: anchor === 'SUBJECT' ? `s${s.item}` : null, rawText: `${s.kind} ${s.timing} ${s.item}`,
});
const page = (o: Partial<DocumentFacts>): DocumentFacts => ({
    subjectId: 's1', decisionId: 'd1', voteResultPhrase: 'ΟΜΟΦΩΝΑ', namedVotes: [], tally: null, presentIds: null, absentIds: null,
    rollCallPresentIds: null, rollCallAbsentIds: null, lists: { rollCallPresent: [], rollCallAbsent: [], decisionPresent: [] }, statedChanges: [], perVoteAbsences: [],
    nameMatches: null, unmatchedNames: [], incomplete: false, rollCallLayout: null, declaredItemNumber: null, declaredOutOfAgenda: null, mayorPresent: null,
    presidedById: null, presidedByName: null, actingSecretaryId: null, hasExtraction: true, statesBodyDecision: false, closingBlockCut: false, closingReadFailed: false, ...o,
});
const conventions = (presentListMeaning: DecisionConventions['presentListMeaning']): DecisionConventions => ({
    version: 1, rollCallLayout: 'mixed', presentListMeaning, attendanceChangeAnchors: ['agenda_item'], statesPerDecisionAttendance: false,
    statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only', mayorStatedSeparately: true, provenance: { source: 'profile' },
});

function derive(list: List, listed: 'P' | 'A', stated: Statement[], anchor: Anchor, outForVote: number[] = []) {
    const input: DerivationInput = {
        cityId: 'c', meetingId: 'm', subjects, rollCall: [], events: [], conventions: conventions(list === 'cumulative' ? 'cumulative' : 'opening'),
        mayorPersonId: null, cityMayorPersonId: null, presidentPersonId: null, secretaryPersonId: null, bodyType: null, subjectIdsWithStoredVotes: [], entries: [], members: new Map(),
        documents: subjects.map((s, i) => page({
            subjectId: s.id, decisionId: `d${i + 1}`,
            rollCallPresentIds: ['other', ...(list !== 'unnamed' && listed === 'P' ? ['x'] : [])], rollCallAbsentIds: list !== 'unnamed' && listed === 'A' ? ['x'] : [],
            statedChanges: stated.filter(z => anchor !== 'SUBJECT' || z.item === i + 1).map(z => change(z, anchor)),
            perVoteAbsences: outForVote.includes(i + 1) ? [{ personId: 'x', decisionNumberFrom: null, decisionNumberTo: null, rawText: 'απουσίαζε' }] : [],
        })),
    };
    const { attendance, votes } = deriveMeetingFacts(input);
    const of = (id: string) => attendance.find(a => a.personId === 'x' && a.subjectId === id)?.status === 'PRESENT' ? 'P' : 'A';
    const voted = subjects.map(s => votes.some(v => v.personId === 'x' && v.subjectId === s.id) ? 'P' : 'A').join('');
    return { attendance: subjects.map(s => of(s.id)).join(''), voted };
}

const orders = <T,>(items: T[]): T[][] => items.length < 2 ? [items]
    : items.flatMap((x, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [x, ...rest]));

interface Case { listed: 'P' | 'A'; stated: Statement[]; expected: Set<string> }
function casesOf(list: List, outForVote: number[] = []): Case[] {
    const cases = new Map<string, Case>();
    for (const course of courses()) {
        if (list === 'unnamed' && (course.present || course.moves.length === 0)) continue;
        const listed = course.present || (list === 'cumulative' && course.moves.length > 0) ? 'P' : 'A';
        for (const stated of statements(course)) {
            // A clerk who writes one sentence twice has written it once.
            const once = [...new Map(stated.map(s => [`${s.kind} ${s.timing} ${s.item}`, s])).values()];
            const key = `${listed} ${once.map(s => `${s.kind} ${s.timing} ${s.item}`).sort().join('; ')}`;
            const c = cases.get(key) ?? { listed, stated: once, expected: new Set<string>() };
            c.expected.add([...truth(course)].map((p, i) => outForVote.includes(i + 1) ? 'A' : p).join(''));
            cases.set(key, c);
        }
    }
    return [...cases.values()];
}

/** The cases whose result is not the truth, or changes with the order the page prints the statements in. */
function wrong(list: List, anchor: Anchor, outForVote: number[] = []): string[] {
    return casesOf(list, outForVote).flatMap(({ listed, stated, expected }) => {
        const results = orders(stated).map(o => derive(list, listed, o, anchor, outForVote));
        const got = new Set(results.map(r => r.attendance));
        const votesFollow = results.every(r => r.voted === r.attendance);
        return got.size === 1 && expected.has([...got][0]) && votesFollow ? []
            : [`${listed}: ${stated.map(s => `${s.kind} ${s.timing} ${s.item}`).join('; ')} → ${[...got]} not ${[...expected]}`];
    });
}

describe('arrivals and departures around neighbouring items', () => {
    it.each(['opening', 'cumulative', 'unnamed'] as const)('derives every combination under a list that is %s', list => {
        expect(casesOf(list).length).toBeGreaterThan(200);
        expect(wrong(list, 'AGENDA_ITEM')).toEqual([]);
        expect(wrong(list, 'DECISION_NUMBER')).toEqual([]);
    });

    it.each([[[1]], [[2]], [[1, 2]], [[1, 3]]])('keeps a member out for the votes on items %j only, whatever else the pages state', outForVote => {
        expect(wrong('opening', 'AGENDA_ITEM', outForVote)).toEqual([]);
        expect(wrong('cumulative', 'AGENDA_ITEM', outForVote)).toEqual([]);
    });

    it('derives changes that each page pins to its own subject, except a pair on the last page that can be a restatement', () => {
        // Item 2 states one of the two changes that the last page states. No later page shows whether the pages restate, so that change is
        // taken as a restatement (Thira), and a member who truly left and came back, or came and left, is read as if they did only the other.
        const isPairOnLastPage = (w: string) => /ARRIVAL DURING 3/.test(w) && /DEPARTURE DURING 3/.test(w);
        expect(wrong('opening', 'SUBJECT').filter(w => !isPairOnLastPage(w))).toEqual([]);
    });
});
