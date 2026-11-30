import { placeEvents, decisionOrdinal, moveChangesOffWithdrawn } from '../placeEvents';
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

describe('moveChangesOffWithdrawn', () => {
    // Items 2 and 3 are withdrawn, and so is the last one.
    const all = [1, 2, 3, 4, 5].map(n => ({ ...subj(`s${n}`, n), withdrawn: [2, 3, 5].includes(n) }));
    const active = all.filter(s => !s.withdrawn);
    const at = (id: string, anchorSubjectId: string, o: Partial<EventRow> = {}) => ev({ id, anchorKind: 'SUBJECT', anchorSubjectId, timing: 'DURING', source: 'manual', ...o });
    const effects = (events: EventRow[]) => {
        const { placed, issues } = placeEvents(active, moveChangesOffWithdrawn(all, events));
        return { at: placed.map(p => [p.event.id, p.effectAt]), issues: issues.map(i => i.code) };
    };

    it('places a change of the office at the next item that is not withdrawn, and past the last item when there is none', () => {
        expect(effects([at('a', 's2'), at('b', 's5', { personId: 'p2' })])).toEqual({ at: [['a', 1], ['b', active.length]], issues: [] });
    });

    it('lets the last of the changes of one member stand when they meet at one item', () => {
        expect(effects([at('back', 's3', { kind: 'ARRIVAL' }), at('left', 's2'), at('other', 's2', { personId: 'p2' })]))
            .toEqual({ at: [['back', 1], ['left', active.length], ['other', 1]], issues: [] });
        expect(effects([at('left', 's3'), at('back', 's4', { kind: 'ARRIVAL' })])).toEqual({ at: [['left', active.length], ['back', 1]], issues: [] });
    });

    it('leaves the changes of the pages, and those at an item that is not withdrawn, as they are', () => {
        const events = [at('page', 's2', { source: 'decision' }), at('own', 's4'), at('gone', 'deleted')];
        expect(moveChangesOffWithdrawn(all, events)).toEqual(events);
        expect(effects(events).issues).toEqual(['UNPLACEABLE_ANCHOR', 'UNPLACEABLE_ANCHOR']);
    });
});
