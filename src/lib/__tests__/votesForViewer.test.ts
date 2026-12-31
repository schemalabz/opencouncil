import { namedRows, recordForViewer, tableRecord } from '../votesForViewer';
import { buildDecisionTable, type DecisionTableSubject } from '../decisionsTable/rows';

const person = (id: string) => ({ id, name: `Name ${id}`, roles: [] });
// In the order of the names, as the read returns them.
const subject = {
    id: 's1', name: 'Θέμα', agendaItemTitle: null, agendaItemIndex: 1, agendaSectionIndex: null, nonAgendaReason: null,
    withdrawn: false, noDecision: false, outcome: null,
    votes: [
        { voteType: 'FOR' as const, person: person('a') }, { voteType: 'AGAINST' as const, person: person('b') },
        { voteType: 'FOR' as const, person: person('c') }, { voteType: 'ABSTAIN' as const, person: person('d') },
    ],
    attendance: [
        { status: 'PRESENT' as const, person: person('a') }, { status: 'PRESENT' as const, person: person('b') },
        { status: 'ABSENT' as const, person: person('e') }, { status: 'PRESENT' as const, person: person('c') }, { status: 'PRESENT' as const, person: person('d') },
    ],
};

describe('recordForViewer', () => {
    it('gives a viewer with the right the rows as they are', () => {
        expect(recordForViewer(subject, true)).toBe(subject);
    });

    it('gives any other viewer no person, and no order that names one', () => {
        const shaped = recordForViewer(subject, false);
        expect(JSON.stringify(shaped)).not.toMatch(/Name [a-e]|"id":"[a-e]"/);
        expect(shaped.votes.map(v => v.voteType)).toEqual(['ABSTAIN', 'AGAINST', 'FOR', 'FOR']);
        expect(shaped.attendance.map(a => a.status)).toEqual(['ABSENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT']);
        expect(namedRows(shaped.votes)).toEqual([]);
    });

    const decision = { decisionNumber: '11/2026', protocolNumber: null, pdfUrl: null, ada: null, summary: null, extractorVersion: null, entered: true, voteResultPhrase: 'Κατά πλειοψηφία' };
    const rowFor = (record: typeof subject, seesNames: boolean) => {
        const row: DecisionTableSubject = { withdrawnOrNoDecisionSetByOffice: false, ...record, decision, ...tableRecord(recordForViewer(record, seesNames)) };
        const { result, voteCounts } = buildDecisionTable([row]).rows[0];
        return { result, voteCounts };
    };

    it.each([
        ['a majority', subject],
        ['every present member κατά', { ...subject, votes: ['a', 'b', 'c', 'd'].map(id => ({ voteType: 'AGAINST' as const, person: person(id) })) as unknown as typeof subject.votes }],
        ['named votes only, as after a refused derivation', { ...subject, votes: subject.votes.filter(v => v.voteType !== 'FOR') }],
        ['no presence known', { ...subject, votes: [], attendance: [] }],
    ])('gives both viewers the same result and the same counts: %s', (_, record) => {
        expect(rowFor(record, false)).toEqual(rowFor(record, true));
    });
});
