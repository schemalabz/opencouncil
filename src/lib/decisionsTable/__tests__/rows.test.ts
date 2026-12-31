import { buildDecisionTable, type DecisionTableSubject } from '../rows';

const subject = (overrides: Partial<DecisionTableSubject> = {}): DecisionTableSubject => ({
    id: 'agenda-1',
    name: 'Summary name',
    agendaItemTitle: 'Agenda title',
    agendaItemIndex: 1,
    agendaSectionIndex: null,
    nonAgendaReason: null,
    withdrawn: false,
    noDecision: false,
    withdrawnOrNoDecisionSetByOffice: false,
    outcome: null,
    decision: null,
    votes: [],
    ...overrides,
});

const decision = (overrides: Partial<NonNullable<DecisionTableSubject['decision']>> = {}) => ({
    decisionNumber: '12/2026',
    protocolNumber: '3456',
    pdfUrl: 'https://example.test/decision.pdf',
    ada: 'ΑΔΑ-1',
    summary: null,
    extractorVersion: '4' as string | null,
    ...overrides,
});

describe('buildDecisionTable', () => {
    it('lists the items taken up out of the agenda first, then the agenda by section and number', () => {
        const table = buildDecisionTable([
            subject({ id: 'a3', agendaItemIndex: 3 }),
            subject({ id: 'b1', agendaItemIndex: 1, agendaSectionIndex: 2 }),
            subject({ id: 'out', agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' }),
            subject({ id: 'a1', agendaItemIndex: 1 }),
        ]);
        expect(table.rows.map(r => r.subject.id)).toEqual(['out', 'a1', 'a3', 'b1']);
        expect(table.rows.map(r => r.section)).toEqual(['outOfAgenda', 'agenda', 'agenda', 'agenda']);
        expect(table.rows[0].index).toBe(1);
    });

    it('folds the subjects before the agenda into their own list, never into the rows', () => {
        const table = buildDecisionTable([
            subject({ id: 'before', agendaItemIndex: 2, nonAgendaReason: 'beforeAgenda', agendaItemTitle: null, name: 'Ερώτηση' }),
            subject({ id: 'a1' }),
        ]);
        expect(table.rows.map(r => r.subject.id)).toEqual(['a1']);
        expect(table.beforeAgenda).toEqual([{ id: 'before', name: 'Ερώτηση' }]);
    });

    it('prints the item as written on the agenda, and the summary name when there is none', () => {
        const [titled, untitled] = buildDecisionTable([
            subject({ id: 'a1', agendaItemIndex: 1 }),
            subject({ id: 'a2', agendaItemIndex: 2, agendaItemTitle: '  ' }),
        ]).rows;
        expect(titled.subject.name).toBe('Agenda title');
        expect(untitled.subject.name).toBe('Summary name');
    });

    it('marks a row with no decision as pending, whatever votes it holds', () => {
        const [row] = buildDecisionTable([subject({ votes: [{ voteType: 'FOR' }] })]).rows;
        expect(row.decision).toBeNull();
        expect(row.result).toBe('none');
        expect(row.voteCounts).toBeNull();
    });

    it('carries the decision number, or the protocol number when the document carries no number of its own', () => {
        const [numbered, protocolOnly, bare] = buildDecisionTable([
            subject({ id: 'a1', agendaItemIndex: 1, decision: decision() }),
            subject({ id: 'a2', agendaItemIndex: 2, decision: decision({ decisionNumber: null }) }),
            subject({ id: 'a3', agendaItemIndex: 3, decision: decision({ decisionNumber: null, protocolNumber: null }) }),
        ]).rows;
        expect(numbered.decision?.number).toBe('12/2026');
        expect(protocolOnly.decision?.number).toBe('3456');
        expect(bare.decision?.number).toBeNull();
        expect(bare.decision?.pdfUrl).toBe('https://example.test/decision.pdf');
    });

    it('reads the result off the votes and keeps the counts behind the word', () => {
        const [row] = buildDecisionTable([
            subject({ decision: decision(), votes: [{ voteType: 'FOR' }, { voteType: 'FOR' }, { voteType: 'AGAINST' }, { voteType: 'PRESENT' }] }),
        ]).rows;
        expect(row.result).toBe('majority');
        expect(row.voteCounts).toMatchObject({ forCount: 2, againstCount: 1, abstainCount: 0, presentCount: 1, didNotVoteCount: 0 });
    });

    it('shows no counts for a document that records no vote', () => {
        const [row] = buildDecisionTable([subject({ decision: decision() })]).rows;
        expect(row.result).toBe('noVote');
        expect(row.voteCounts).toBeNull();
    });

    it('tells a decision that nobody read from one whose document records no vote', () => {
        const [never, oldVersion, oldWithVotes] = buildDecisionTable([
            subject({ id: 'a1', agendaItemIndex: 1, decision: decision({ extractorVersion: null }) }),
            subject({ id: 'a2', agendaItemIndex: 2, decision: decision({ extractorVersion: '3' }) }),
            // Read before v4: the votes of that time still stand behind the word.
            subject({ id: 'a3', agendaItemIndex: 3, decision: decision({ extractorVersion: null }), votes: [{ voteType: 'FOR' }] }),
        ]).rows;
        expect([never.result, oldVersion.result, oldWithVotes.result]).toEqual(['unread', 'unread', 'unanimous']);
        expect(never.voteCounts).toBeNull();
    });

    it('calls a withdrawn subject withdrawn and gives it no summary', () => {
        const [row] = buildDecisionTable([
            subject({ withdrawn: true, outcome: 'Αποσύρθηκε από τον εισηγητή.', decision: decision({ summary: 'Εγκρίνει.' }) }),
        ]).rows;
        expect(row.result).toBe('withdrawn');
        expect(row.summary).toBeNull();
    });

    it('says that the body took no decision on an item the office marked so, and keeps its text (G16)', () => {
        const [row] = buildDecisionTable([
            subject({ noDecision: true, outcome: 'Από τη συζήτηση', decision: decision({ entered: true, decisionNumber: null, protocolNumber: null, pdfUrl: null, ada: null, summary: 'Ενημέρωση για τα έργα.' }) }),
        ]).rows;
        expect(row.result).toBe('noDecision');
        expect(row.voteCounts).toBeNull();
        expect(row.decision?.number).toBeNull();
        expect(row.summary).toEqual({ text: 'Ενημέρωση για τα έργα.', source: 'office' });
    });

    it('prefers the document summary over what the transcript says', () => {
        const [fromDocument, fromDiscussion, none] = buildDecisionTable([
            subject({ id: 'a1', agendaItemIndex: 1, outcome: 'Από τη συζήτηση', decision: decision({ summary: 'Από το έγγραφο' }) }),
            subject({ id: 'a2', agendaItemIndex: 2, outcome: 'Από τη συζήτηση', decision: decision({ summary: '   ' }) }),
            subject({ id: 'a3', agendaItemIndex: 3, outcome: '' }),
        ]).rows;
        expect(fromDocument.summary).toEqual({ text: 'Από το έγγραφο', source: 'document' });
        expect(fromDiscussion.summary).toEqual({ text: 'Από τη συζήτηση', source: 'discussion' });
        expect(none.summary).toBeNull();
    });

    describe('the office entry and the names (issue 1029)', () => {
        const voters = new Map([
            ['k', { name: 'Καραβίδας Νικόλαος', surname: 'Καραβίδας', partyId: 'ls', partyName: 'Λαϊκή Συσπείρωση Ζωγράφου' }],
            ['m', { name: 'Μπαρμπέρης Γιάννης', surname: 'Μπαρμπέρης', partyId: 'ls', partyName: 'Λαϊκή Συσπείρωση Ζωγράφου' }],
            ['l', { name: 'Λάππας Βασίλειος', surname: 'Λάππας', partyId: 'sd', partyName: 'Συμμαχία Δημιουργίας' }],
            ['x', { name: 'Ξανθός Χρήστος', surname: 'Ξανθός', partyId: 'sd', partyName: 'Συμμαχία Δημιουργίας' }],
        ]);
        const present = ['k', 'm', 'l', 'x'].map(personId => ({ personId, status: 'PRESENT' as const }));
        const votes = [
            { personId: 'k', voteType: 'AGAINST' as const }, { personId: 'm', voteType: 'AGAINST' as const },
            { personId: 'l', voteType: 'ABSTAIN' as const }, { personId: 'x', voteType: 'FOR' as const },
            // Two more members of the majority, of a party the table does not name.
            { personId: 'y', voteType: 'FOR' as const }, { personId: 'z', voteType: 'FOR' as const },
        ];

        it('names a party whose present members all voted alike, and a member who differs from their party (G5, G6)', () => {
            const [row] = buildDecisionTable([subject({ decision: decision(), votes, presence: present })], { voters, groupByParty: true }).rows;
            expect(row.result).toBe('majority');
            expect(row.named).toEqual([
                { vote: 'AGAINST', entries: [{ kind: 'party', partyName: 'Λαϊκή Συσπείρωση Ζωγράφου', surnames: ['Καραβίδας', 'Μπαρμπέρης'] }] },
                { vote: 'ABSTAIN', entries: [{ kind: 'person', name: 'Λάππας Βασίλειος', partyName: 'Συμμαχία Δημιουργίας' }] },
            ]);
        });

        it('names each member on a committee', () => {
            const [row] = buildDecisionTable([subject({ decision: decision(), votes, presence: present })], { voters, groupByParty: false }).rows;
            expect(row.named[0].entries.map(e => e.kind)).toEqual(['person', 'person']);
        });

        it('reads λευκό with nobody κατά as unanimous, and still names the λευκό (G15)', () => {
            const [row] = buildDecisionTable([subject({
                decision: decision(), presence: present,
                votes: [{ personId: 'k', voteType: 'ABSTAIN' }, { personId: 'm', voteType: 'ABSTAIN' }, { personId: 'l', voteType: 'FOR' }, { personId: 'x', voteType: 'FOR' }],
            })], { voters, groupByParty: true }).rows;
            expect(row.result).toBe('unanimous');
            expect(row.named).toEqual([{ vote: 'ABSTAIN', entries: [{ kind: 'party', partyName: 'Λαϊκή Συσπείρωση Ζωγράφου', surnames: ['Καραβίδας', 'Μπαρμπέρης'] }] }]);
        });

        it('gives an entered decision with no document a result, and prints only its own «Περίληψη» (G1, G7)', () => {
            const [row] = buildDecisionTable([subject({
                outcome: 'What the transcript says.',
                decision: decision({ pdfUrl: null, ada: null, entered: true, summary: null }),
                votes: [{ voteType: 'FOR' }, { voteType: 'FOR' }],
            })]).rows;
            expect(row.result).toBe('unanimous');
            expect(row.summary).toBeNull();
            expect(row.decision?.number).toBe('12/2026');
        });

        it('takes the result the office chose while no FOR row exists, before a roll call', () => {
            const [majority, unanimous] = buildDecisionTable([
                subject({ id: 'm', decision: decision({ pdfUrl: null, entered: true, voteResultPhrase: 'Κατά πλειοψηφία' }), votes: [{ personId: 'k', voteType: 'AGAINST' }] }),
                subject({ id: 'u', agendaItemIndex: 2, decision: decision({ pdfUrl: null, entered: true, voteResultPhrase: 'Ομόφωνα' }), votes: [] }),
            ]).rows;
            expect(majority.result).toBe('majority');
            expect(unanimous.result).toBe('unanimous');
        });

        describe('an entered item «Κατά πλειοψηφία» with 3 members present (G19)', () => {
            const enteredRow = (votes: DecisionTableSubject['votes'], presence: DecisionTableSubject['presence']) => buildDecisionTable([subject({
                decision: decision({ pdfUrl: null, entered: true, voteResultPhrase: 'Κατά πλειοψηφία' }), votes, presence,
            })]).rows[0];
            const threePresent = ['k', 'm', 'l'].map(personId => ({ personId, status: 'PRESENT' as const }));
            const against = (...ids: string[]) => ids.map(personId => ({ personId, voteType: 'AGAINST' as const }));
            const abstain = (...ids: string[]) => ids.map(personId => ({ personId, voteType: 'ABSTAIN' as const }));

            it('is rejected when all of them voted κατά', () => {
                expect(enteredRow(against('k', 'm', 'l'), threePresent).result).toBe('rejected');
            });

            it('is rejected when one voted κατά and the rest λευκό', () => {
                expect(enteredRow([...against('k'), ...abstain('m', 'l')], threePresent).result).toBe('rejected');
            });

            it('keeps the result the office chose while no presence is known', () => {
                expect(enteredRow(against('k', 'm', 'l'), []).result).toBe('majority');
                expect(enteredRow(against('k', 'm', 'l'), undefined).result).toBe('majority');
            });

            it('counts a present member with no vote row as υπέρ: a refused derivation writes only the named votes', () => {
                const row = enteredRow(against('k'), threePresent);
                expect(row.result).toBe('majority');
                expect(row.voteCounts).toMatchObject({ forCount: 2, againstCount: 1 });
            });
        });

        it('does not infer υπέρ on an item that comes from a document', () => {
            const [row] = buildDecisionTable([subject({
                decision: decision({ voteResultPhrase: 'Κατά πλειοψηφία' }), votes: [{ personId: 'k', voteType: 'AGAINST' }], presence: present,
            })]).rows;
            expect(row.result).toBe('rejected');
            expect(row.voteCounts).toMatchObject({ forCount: 0, againstCount: 1 });
        });
    });
});
