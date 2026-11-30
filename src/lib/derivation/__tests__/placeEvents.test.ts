import { itemAfter, missingChanges, openAtStart, placeEvents, decisionOrdinal, placeOfficeChanges, officeStatusAtStart, rollCallAtStart, statusAtStart } from '../placeEvents';
import type { EventRow, OrderedSubject } from '../types';

const subj = (id: string, idx: number | null, reason: 'beforeAgenda' | 'outOfAgenda' | null = null, decisionNumber: string | null = null): OrderedSubject =>
    ({ id, name: id, agendaItemIndex: idx, nonAgendaReason: reason, decisionNumber });
const ev = (o: Partial<EventRow>): EventRow => ({
    id: 'e', personId: 'p1', kind: 'DEPARTURE', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: null, anchorNonAgendaReason: null,
    anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: null, rawText: '',
    reportingDocuments: 1, totalDocuments: 1, source: 'decision', ...o,
});
// discussed order: OA1, #1, #2, #3 — an out-of-agenda subject carries no agendaItemIndex.
const order = [subj('oa1', null, 'outOfAgenda'), subj('s1', 1, null, '284/2026'), subj('s2', 2, null, '286/2026'), subj('s3', 3, null, '304/2026')];

describe('decisionOrdinal', () => {
    it('reads the first digit run', () => { expect(decisionOrdinal('286/2026')).toBe(286); expect(decisionOrdinal(null)).toBeNull(); });
});

describe('placeEvents', () => {
    it('agenda item during → that subject, for a departure as for an arrival; after → the next', () => {
        // Vrilissia ΔΣ 22/12/2025 item 3: «Ράπτη… κατά τη συζήτηση του 3ου θέματος αποχώρησε», and the item's ΤΑ ΜΕΛΗ leaves her out.
        const { placed } = placeEvents(order, [
            ev({ id: 'a', anchorAgendaItemIndex: 2, timing: 'DURING', kind: 'DEPARTURE' }),
            ev({ id: 'b', anchorAgendaItemIndex: 2, timing: 'AFTER' }),
            ev({ id: 'c', anchorAgendaItemIndex: 2, timing: 'BEFORE' }),
        ]);
        expect(placed.map(p => [p.event.id, p.effectAt])).toEqual([['a', 2], ['b', 3], ['c', 2]]);
    });
    it('out-of-agenda item matches the N-th out-of-agenda subject, which carries no agendaItemIndex', () => {
        const { placed, issues } = placeEvents(order, [ev({ anchorAgendaItemIndex: 1, anchorNonAgendaReason: 'outOfAgenda', timing: 'DURING' })]);
        expect(issues).toEqual([]);
        expect(placed[0].effectAt).toBe(0);
    });
    it('out-of-agenda anchors count the out-of-agenda subjects in order', () => {
        const twoOA = [subj('oa1', null, 'outOfAgenda'), subj('s1', 1), subj('oa2', null, 'outOfAgenda')];
        const { placed, issues } = placeEvents(twoOA, [
            ev({ id: 'a', anchorAgendaItemIndex: 2, anchorNonAgendaReason: 'outOfAgenda', timing: 'DURING' }),
            ev({ id: 'b', anchorAgendaItemIndex: 3, anchorNonAgendaReason: 'outOfAgenda', timing: 'DURING' }),
        ]);
        expect(placed.map(p => [p.event.id, p.effectAt])).toEqual([['a', 2]]);
        expect(issues[0]).toMatchObject({ code: 'UNPLACEABLE_ANCHOR' });
    });
    it('an agenda anchor with no agenda item is unplaceable, not the first index-less subject', () => {
        const { placed, issues } = placeEvents([subj('pre', null, 'beforeAgenda'), subj('s1', 1)], [ev({ anchorAgendaItemIndex: null, timing: 'DURING' })]);
        expect(placed).toEqual([]);
        expect(issues[0]).toMatchObject({ code: 'UNPLACEABLE_ANCHOR', params: { reason: 'noAgendaItem' } });
    });
    it('decision number lands on the first subject that reaches it', () => {
        const { placed } = placeEvents(order, [
            ev({ id: 'd', anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '286', timing: 'DURING' }),
            ev({ id: 'e', anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '286', timing: 'AFTER' }),
            ev({ id: 'f', anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '290', timing: 'DURING' }),
        ]);
        expect(placed.map(p => [p.event.id, p.effectAt])).toEqual([['d', 2], ['e', 3], ['f', 3]]);
    });
    it('after a decision that no subject has is before the next decision, not after it', () => {
        const { placed } = placeEvents(order, [ev({ anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '290', timing: 'AFTER' })]);
        expect(placed.map(p => p.effectAt)).toEqual([3]);
    });
    it('a decision number lands on its own subject where a higher number was discussed before it', () => {
        const moved = [subj('a', 1, null, '31/2026'), subj('b', 9, null, '40/2026'), subj('c', 2, null, '32/2026'), subj('d', 3, null, '33/2026')];
        const { placed } = placeEvents(moved, [ev({ anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '32', timing: 'DURING' })]);
        expect(placed.map(p => p.effectAt)).toEqual([2]);
    });
    it('after a phase is after its last subject', () => {
        const { placed } = placeEvents(order, [ev({ anchorKind: 'PHASE', anchorPhase: 'OUT_OF_AGENDA', timing: 'AFTER', rawText: 'αποχώρησε μετά τα εκτός ημερήσιας διάταξης θέματα' })]);
        expect(placed.map(p => p.effectAt)).toEqual([1]);
    });
    it('after the vote on the urgency of an out-of-agenda item is before the vote on the item', () => {
        // Athens nov5_2026: the page counts nine FOR votes, and the ninth is this member's.
        const { placed } = placeEvents(order, [ev({ kind: 'ARRIVAL', anchorKind: 'PHASE', anchorPhase: 'OUT_OF_AGENDA', timing: 'AFTER',
            rawText: 'μετά από την ψηφοφορία του εκτός Η/Δ θέματος που αφορά την έγκριση του κατεπείγοντος προσήλθε' })]);
        expect(placed.map(p => p.effectAt)).toEqual([0]);
    });
    it('after the last printed decision is after the last subject, not unplaceable', () => {
        const { placed, issues } = placeEvents(order, [
            ev({ id: 'd', anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '304', timing: 'AFTER' }),
            ev({ id: 'e', anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '400', timing: 'AFTER' }),
        ]);
        expect(placed.map(p => [p.event.id, p.effectAt])).toEqual([['d', 4], ['e', 4]]);
        expect(issues).toEqual([]);
    });
    it('a decision number no subject reaches is still unplaceable when the event happens during it', () => {
        const { placed, issues } = placeEvents(order, [ev({ anchorKind: 'DECISION_NUMBER', anchorDecisionNumber: '400', timing: 'DURING' })]);
        expect(placed).toEqual([]);
        expect(issues[0]).toMatchObject({ code: 'UNPLACEABLE_ANCHOR' });
    });
    it('subject anchor is the agenda anchor of that subject', () => {
        const { placed } = placeEvents(order, [ev({ anchorKind: 'SUBJECT', anchorSubjectId: 's3', timing: 'BEFORE' }), ev({ id: 'g', anchorKind: 'SUBJECT', anchorSubjectId: 's3', timing: 'AFTER' })]);
        expect(placed.map(p => p.effectAt)).toEqual([3, 4]);
    });
    it('phases resolve to block starts', () => {
        const { placed, issues } = placeEvents(order, [
            ev({ id: 'p', anchorKind: 'PHASE', anchorPhase: 'PRE_AGENDA' }),
            ev({ id: 'q', anchorKind: 'PHASE', anchorPhase: 'OUT_OF_AGENDA' }),
        ]);
        expect(placed.map(p => [p.event.id, p.effectAt])).toEqual([['p', 0], ['q', 0]]);
        expect(issues).toEqual([]);
    });
    it('an out-of-agenda phase with no such subject takes effect before the first subject, and says so', () => {
        // Athens ΔΣ jan14_2026 has no out-of-agenda subject: «Προσήλθε κατά τη συζήτηση των εκτός
        // ημερήσιας διάταξης θεμάτων ο κ. Ευγ. Κολλάτος», who is named in ΑΠΟΧΗ on item 2.
        const rawText = 'Προσήλθε κατά τη συζήτηση των εκτός ημερήσιας διάταξης θεμάτων';
        const { placed, issues } = placeEvents([subj('s1', 1), subj('s2', 2)], [ev({ kind: 'ARRIVAL', anchorKind: 'PHASE', anchorPhase: 'OUT_OF_AGENDA', rawText })]);
        expect(placed.map(p => p.effectAt)).toEqual([0]);
        expect(issues).toEqual([{ code: 'OUT_OF_AGENDA_PLACED_FIRST', subjectId: 's1', personId: 'p1', source: 'decision', rawText, params: { kind: 'ARRIVAL' } }]);
    });
    it('an out-of-agenda phase lands on the first out-of-agenda subject when the meeting has one, with no note', () => {
        const { placed, issues } = placeEvents([subj('s1', 1), subj('oa1', null, 'outOfAgenda')], [ev({ anchorKind: 'PHASE', anchorPhase: 'OUT_OF_AGENDA' })]);
        expect(placed.map(p => p.effectAt)).toEqual([1]);
        expect(issues).toEqual([]);
    });
    it('session start and end', () => {
        const { placed } = placeEvents(order, [ev({ anchorKind: 'SESSION_START', kind: 'ARRIVAL' }), ev({ id: 'z', anchorKind: 'SESSION_END', kind: 'DEPARTURE' })]);
        expect(placed.map(p => p.effectAt)).toEqual([0, 4]);
    });
    it('an agenda index that exists nowhere is unplaceable', () => {
        const { placed, issues } = placeEvents(order, [ev({ anchorAgendaItemIndex: 9, timing: 'DURING' })]);
        expect(placed).toEqual([]); expect(issues[0].code).toBe('UNPLACEABLE_ANCHOR');
    });
});

describe('statusAtStart', () => {
    // Discussed 2, 3, 1, 4; items 3 and 4 are withdrawn, so a change at 4 has no effect.
    const ordered = [2, 3, 1, 4].map(n => ({ id: `s${n}`, withdrawn: n === 3 || n === 4 }));
    const change = (kind: 'ARRIVAL' | 'DEPARTURE', subjectId: string | null, personId = 'p1') => ({ personId, kind, subjectId });

    it.each([
        ['an arrival before a departure, in the order of discussion', [change('DEPARTURE', 's1'), change('ARRIVAL', 's2')], 'ABSENT'],
        ['a departure at a withdrawn item before an arrival', [change('ARRIVAL', 's1'), change('DEPARTURE', 's3')], 'PRESENT'],
        ['a member who left and came back at one item, and left later', [change('DEPARTURE', 's1'), change('DEPARTURE', 's2'), change('ARRIVAL', 's2')], 'PRESENT'],
        ['a member who came and left at one item, and came back later', [change('ARRIVAL', 's1'), change('DEPARTURE', 's2'), change('ARRIVAL', 's2')], 'ABSENT'],
        ['one arrival entered two times', [change('ARRIVAL', 's1'), change('ARRIVAL', 's1')], 'ABSENT'],
        ['a departure before the arrival after the last item', [change('ARRIVAL', 's4'), change('DEPARTURE', 's1')], 'PRESENT'],
    ] as const)('reads %s', (_case, changes, status) => {
        expect([...statusAtStart(ordered, changes)]).toEqual([['p1', status]]);
    });

    it.each([[['ARRIVAL', 'DEPARTURE']], [['DEPARTURE', 'ARRIVAL']]] as const)('leaves the mark to the office for %s at one item, and nothing else', kinds => {
        expect(statusAtStart(ordered, kinds.map(kind => change(kind, 's1'))).size).toBe(0);
    });

    it('gives no status for a change after the last item that is not withdrawn, or at no item of the order', () => {
        expect(statusAtStart(ordered, [change('ARRIVAL', 's4'), change('ARRIVAL', null, 'p2'), change('ARRIVAL', 'deleted', 'p3')]).size).toBe(0);
    });

    it('moves the rows of the office only, by the changes of the office only', () => {
        const manual = (o: Partial<EventRow>) => ev({ anchorKind: 'SUBJECT', anchorSubjectId: 's1', kind: 'ARRIVAL', source: 'manual', ...o });
        const atStart = officeStatusAtStart(ordered, [manual({ personId: 'office' }), manual({ personId: 'document' }), manual({ personId: 'page', source: 'decision' })]);
        expect([...atStart]).toEqual([['office', 'ABSENT'], ['document', 'ABSENT']]);
        const row = (personId: string, source: 'manual' | 'decision') => ({ personId, status: 'PRESENT' as const, source });
        expect(rollCallAtStart([row('office', 'manual'), row('document', 'decision'), row('page', 'manual')], atStart).map(r => r.status)).toEqual(['ABSENT', 'PRESENT', 'PRESENT']);
    });
});

describe('what the form of the office says about an entry', () => {
    const items = [1, 2, 3].map(n => ({ id: `s${n}`, withdrawn: false }));
    const at = (kind: 'ARRIVAL' | 'DEPARTURE', n: number) => ({ personId: 'p', kind, subjectId: `s${n}` });
    const missing = (mark: 'PRESENT' | 'ABSENT', ...changes: ReturnType<typeof at>[]) => missingChanges(items, changes, new Map([['p', mark]])).get('p');

    it('gives the missing change, the item that cannot follow, and whether the mark at the start contradicts it', () => {
        expect(missing('ABSENT', at('DEPARTURE', 2))).toEqual({ kind: 'ARRIVAL', subjectId: 's2', first: true });
        expect(missing('PRESENT', at('DEPARTURE', 3), at('DEPARTURE', 1))).toEqual({ kind: 'ARRIVAL', subjectId: 's3', first: false });
        expect(missing('PRESENT', at('DEPARTURE', 1), at('ARRIVAL', 3))).toBeUndefined();
    });

    it('gives the item of the changes that leave the start open, and nobody whose start is settled', () => {
        expect(openAtStart(items, [at('ARRIVAL', 2), at('DEPARTURE', 2)])).toEqual(new Map([['p', 's2']]));
        expect(openAtStart(items, [at('ARRIVAL', 2), at('DEPARTURE', 2), at('ARRIVAL', 3)]).size).toBe(0);
        expect(openAtStart(items, [at('ARRIVAL', 2)]).size).toBe(0);
    });

    it('gives the next item that remains, and none after the last', () => {
        expect(itemAfter(items, 's1')).toBe('s2');
        expect(itemAfter(items, 's1', [items[2]])).toBe('s3');
        expect(itemAfter(items, 's3')).toBeNull();
        expect(itemAfter(items, 'other')).toBeNull();
    });
});

describe('placeOfficeChanges', () => {
    // Items 2 and 3 are withdrawn, and so is the last one.
    const all = [1, 2, 3, 4, 5].map(n => ({ ...subj(`s${n}`, n), withdrawn: [2, 3, 5].includes(n) }));
    const active = all.filter(s => !s.withdrawn);
    const at = (id: string, anchorSubjectId: string, o: Partial<EventRow> = {}) => ev({ id, anchorKind: 'SUBJECT', anchorSubjectId, timing: 'DURING', source: 'manual', ...o });
    const effects = (events: EventRow[], marks: ReadonlyArray<readonly [string, 'PRESENT' | 'ABSENT']> = [['p1', 'PRESENT'], ['p2', 'PRESENT']]) => {
        const { placed, issues } = placeEvents(active, placeOfficeChanges(all, events, new Map(marks)));
        return { at: placed.map(p => [p.event.id, p.effectAt]), issues: issues.map(i => i.code) };
    };

    it('places a change of the office at the next item that is not withdrawn, and past the last item when there is none', () => {
        expect(effects([at('a', 's2'), at('b', 's5', { personId: 'p2' })])).toEqual({ at: [['a', 1], ['b', active.length]], issues: [] });
    });

    it('keeps no change where the changes of one member that meet at one item leave them where they were', () => {
        const none = active.length;
        expect(effects([at('back', 's3', { kind: 'ARRIVAL' }), at('left', 's2'), at('other', 's2', { personId: 'p2' })]))
            .toEqual({ at: [['left', none], ['back', none], ['other', 1]], issues: [] });
        expect(effects([at('left', 's3'), at('back', 's4', { kind: 'ARRIVAL' })])).toEqual({ at: [['left', none], ['back', none]], issues: [] });
    });

    it('keeps the last change where they leave the member on the other side', () => {
        const events = [at('left', 's2'), at('back', 's4', { kind: 'ARRIVAL' }), at('again', 's4')];
        expect(effects(events)).toEqual({ at: [['left', active.length], ['back', active.length], ['again', 1]], issues: [] });
    });

    it('gives the changes of one member in the order they happened, in their own places', () => {
        const events = [at('back', 's4', { kind: 'ARRIVAL' }), at('other', 's1', { personId: 'p2' }), at('left', 's4'), at('first', 's1'), at('came', 's1', { kind: 'ARRIVAL' })];
        expect(placeOfficeChanges(all, events, new Map([['p1', 'PRESENT']])).map(e => e.id)).toEqual(['first', 'other', 'came', 'left', 'back']);
    });

    it('leaves the changes of the pages, and those at an item that is not withdrawn, as they are', () => {
        const events = [at('page', 's2', { source: 'decision' }), at('own', 's4'), at('gone', 'deleted')];
        expect(placeOfficeChanges(all, events, new Map())).toEqual(events);
        expect(effects(events).issues).toEqual(['UNPLACEABLE_ANCHOR', 'UNPLACEABLE_ANCHOR']);
    });
});
