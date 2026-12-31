import { renderDecisionsTableDocx, wordCellLines } from '../DecisionsTableDocx';
import { docxPart, docxParts } from '../../../../../tests/helpers/docx';
import type { DecisionsTableData } from '@/lib/decisionsTable/getDecisionsTableData';
import { buildDecisionTable, type DecisionTableRow, type DecisionTableSubject } from '@/lib/decisionsTable/rows';

type RowOverrides = Omit<Partial<DecisionTableRow>, 'subject'> & { subject?: Partial<DecisionTableRow['subject']> };

const row = ({ subject, ...rest }: RowOverrides = {}): DecisionTableRow => ({
    subject: { id: 's1', name: 'Έγκριση προϋπολογισμού', agendaItemIndex: 1, nonAgendaReason: null, withdrawn: false, noDecision: false, withdrawnOrNoDecisionSetByOffice: false, ...subject },
    section: 'agenda',
    index: 1,
    decision: { number: '12/2026', pdfUrl: 'https://diavgeia.gov.gr/doc/x', ada: 'ΑΔΑ' },
    result: 'majority',
    voteCounts: { forCount: 18, againstCount: 12, abstainCount: 0, presentCount: 0, didNotVoteCount: 0, passed: true, isUnanimous: false },
    named: [],
    summary: { text: 'Εγκρίνει τον προϋπολογισμό του 2026.', source: 'document' },
    ...rest,
});

function data(rows: DecisionTableRow[], beforeAgenda: DecisionsTableData['table']['beforeAgenda'] = []): DecisionsTableData {
    return {
        city: { name_municipality: 'Δήμος Ζωγράφου', timezone: 'Europe/Athens' },
        meeting: { id: 'm1', cityId: 'zografou', name: 'Δημοτικό Συμβούλιο · 3η Τακτική · 21/07/2026', dateTime: '2026-07-21T16:00:00.000Z', protocolNumber: null },
        table: { rows, beforeAgenda },
    };
}

async function documentText(blob: Blob): Promise<string> {
    return (await docxPart(blob)).replace(/<[^>]+>/g, ' ');
}

describe('renderDecisionsTableDocx', () => {
    // `DecisionsTablePanel.test.tsx` has the same case for the public table (issue 1029, G20).
    it('numbers the items out of the agenda from 1, and the agenda by its own numbers', async () => {
        const item = (id: string, agendaItemIndex: number | null): DecisionTableSubject => ({
            id, name: id, agendaItemTitle: null, agendaItemIndex, agendaSectionIndex: null, nonAgendaReason: agendaItemIndex === null ? 'outOfAgenda' : null,
            withdrawn: false, noDecision: false, withdrawnOrNoDecisionSetByOffice: false, outcome: null, decision: null, votes: [],
        });
        const { rows } = buildDecisionTable([item('a1', 1), item('x', null), item('a2', 2), item('y', null)]);
        const xml = await docxPart(await renderDecisionsTableDocx(data(rows)));
        const firstCells = xml.split('<w:tr>').slice(1).map(tr => tr.split('</w:tc>')[0].replace(/<[^>]+>/g, ''));
        expect(firstCells).toEqual(['α/α', '1', '2', 'α/α', '1', '2']);
    });

    it('prints the title block, the number, the summary, and the result with its counts', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data([row()])));
        expect(text).toContain('ΔΗΜΟΣ ΖΩΓΡΑΦΟΥ');
        expect(text).toContain('ΠΙΝΑΚΑΣ ΑΠΟΦΑΣΕΩΝ');
        expect(text).toContain('Δημοτικό Συμβούλιο · 3η Τακτική · 21/07/2026');
        // The body and the date are in the label; no line prints them again.
        expect(text.match(/Δημοτικό Συμβούλιο/g)).toHaveLength(1);
        expect(text).not.toContain('21 Ιουλίου 2026');
        expect(text).toContain('12/2026');
        expect(text).toContain('Εγκρίνει τον προϋπολογισμό του 2026.');
        expect(text).toContain('Εγκρίθηκε κατά πλειοψηφία (18 υπέρ, 12 κατά)');
    });

    it('has the four columns of the Zografou table, in their order (G12)', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data([row()])));
        const at = (label: string) => text.indexOf(label);
        expect(at('α/α')).toBeGreaterThanOrEqual(0);
        expect(at('α/α')).toBeLessThan(at('Αριθμ. Απόφασης'));
        expect(at('Αριθμ. Απόφασης')).toBeLessThan(at('Θέμα'));
        expect(at('Θέμα')).toBeLessThan(at('Περίληψη - Ψηφοφορία'));
        expect(text).not.toContain('Αποτέλεσμα');
    });

    it('puts the result, the «Περίληψη» and the names in one cell: a party as a whole, a member with their party (G5, G6, G12, G15)', () => {
        const lines = wordCellLines(row({
            result: 'unanimous',
            voteCounts: { forCount: 20, againstCount: 0, abstainCount: 3, presentCount: 0, didNotVoteCount: 0, passed: true, isUnanimous: true },
            summary: { text: '40€ ανά συνεδρίαση.', source: 'document' },
            named: [{ vote: 'ABSTAIN', entries: [
                { kind: 'party', partyName: 'Λαϊκή Συσπείρωση Ζωγράφου', surnames: ['Καραβίδας', 'Μπαρμπέρης'] },
                { kind: 'person', name: 'Λάππας Βασίλειος', partyName: 'Συμμαχία Δημιουργίας' },
            ] }],
        }));
        expect(lines).toEqual([
            'Εγκρίθηκε ομόφωνα',
            '40€ ανά συνεδρίαση.',
            'ΛΕΥΚΟ ψήφισαν',
            '• Λαϊκή Συσπείρωση Ζωγράφου (κ.κ. Καραβίδας, Μπαρμπέρης)',
            '• Λάππας Βασίλειος (Συμμαχία Δημιουργίας)',
        ]);
    });

    it('prints only the result for an entered item with no «Περίληψη» (G7)', () => {
        expect(wordCellLines(row({
            result: 'unanimous', summary: null,
            voteCounts: { forCount: 20, againstCount: 0, abstainCount: 0, presentCount: 0, didNotVoteCount: 0, passed: true, isUnanimous: true },
        }))).toEqual(['Εγκρίθηκε ομόφωνα']);
    });

    it('prints the protocol number the office gave the table (G10)', async () => {
        const text = await documentText(await renderDecisionsTableDocx({ ...data([row()]), meeting: { ...data([]).meeting, protocolNumber: '79982' } }));
        expect(text).toContain('Αριθ. Πρωτ. 79982');
    });

    it('labels a summary read off the transcript, and only that one', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data([
            row({ subject: { id: 'a1' } }),
            row({ subject: { id: 'a2', agendaItemIndex: 2 }, decision: null, result: 'none', voteCounts: null, summary: { text: 'Ενέκρινε την αναμόρφωση.', source: 'discussion' } }),
        ])));
        expect(text).toContain('Ενέκρινε την αναμόρφωση. · Από τη συζήτηση');
        expect(text).toContain('Εγκρίνει τον προϋπολογισμό του 2026.');
        expect(text.match(/Από τη συζήτηση/g)).toHaveLength(1);
    });

    it('says a missing decision is pending and leaves its summary cell empty', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data([
            row({ decision: null, result: 'none', voteCounts: null, summary: null }),
        ])));
        expect(text).toContain('Εκκρεμεί');
        expect(text).not.toContain('undefined');
    });

    it('keeps a withdrawn item as a row that says so, with no decision number (G13)', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data([
            row({ subject: { withdrawn: true }, result: 'withdrawn', voteCounts: null, summary: null }),
        ])));
        expect(text).toContain('Αποσύρθηκε');
        expect(text).not.toContain('12/2026');
    });

    it('keeps an item with no decision as a row that says so, with no decision number (G16)', async () => {
        const noDecision = row({ subject: { noDecision: true }, decision: { number: null, pdfUrl: null, ada: null }, result: 'noDecision', voteCounts: null, summary: { text: 'Ενημέρωση για τα έργα.', source: 'document' } });
        expect(wordCellLines(noDecision)).toEqual(['Χωρίς αριθμό απόφασης', 'Ενημέρωση για τα έργα.']);
        const text = await documentText(await renderDecisionsTableDocx(data([noDecision])));
        expect(text).toContain('Χωρίς αριθμό απόφασης');
        expect(text).not.toContain('Εκκρεμεί');
    });

    it('puts the out-of-agenda items first, under their heading, also when the meeting has no other section (G3)', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data([
            row({ subject: { id: 'out', name: 'Κατεπείγουσα προμήθεια αλατιού', agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' }, section: 'outOfAgenda' }),
            row(),
        ])));
        expect(text.indexOf('ΘΕΜΑΤΑ ΕΚΤΟΣ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ')).toBeLessThan(text.indexOf('Κατεπείγουσα προμήθεια αλατιού'));
        expect(text.indexOf('Κατεπείγουσα προμήθεια αλατιού')).toBeLessThan(text.indexOf('Έγκριση προϋπολογισμού'));
        const none = await documentText(await renderDecisionsTableDocx(data([row()])));
        expect(none).not.toContain('ΕΚΤΟΣ ΗΜΕΡΗΣΙΑΣ');
    });

    it('splits the two registers under their own headings, and counts the pre-agenda subjects in a line', async () => {
        const text = await documentText(await renderDecisionsTableDocx(data(
            [
                row({ subject: { id: 'out', agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' }, section: 'outOfAgenda' }),
                row(),
            ],
            [{ id: 'b', name: 'Ερώτηση' }, { id: 'c', name: 'Ανακοίνωση' }],
        )));
        expect(text).toContain('ΘΕΜΑΤΑ ΕΚΤΟΣ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ');
        expect(text).toContain('ΘΕΜΑΤΑ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ');
        expect(text).toContain('Πριν από την ημερήσια διάταξη · 2 θέματα');
    });

    it('prints a landscape page: wider than tall, with a fixed-width table inside its margins', async () => {
        const xml = await docxPart(await renderDecisionsTableDocx(data([row()])));
        // The library swaps the sizes it is given for a landscape section; what matters is what it writes.
        expect(xml).toMatch(/<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/);
        expect(xml).toMatch(/<w:tblLayout w:type="fixed"\/>/);
        expect(xml).toMatch(/<w:tblW w:type="dxa" w:w="14570"\/>/);
    });

    it('puts the page number at the right margin of the landscape page, and no header on the first page', async () => {
        const parts = await docxParts(await renderDecisionsTableDocx(data([row()])));
        const headers = Object.entries(parts).filter(([name]) => /^word\/header\d*\.xml$/.test(name)).map(([, xml]) => xml);
        expect(headers.some(header => /w:tab w:val="right" w:pos="14570"/.test(header))).toBe(true);
        expect(parts['word/document.xml']).toMatch(/<w:titlePg\/>/);
    });
});
