import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { DecisionsTablePanel } from '../DecisionsTablePanel';
import { wordCellLines } from '@/components/meetings/docx/DecisionsTableDocx';
import { buildDecisionTable } from '@/lib/decisionsTable/rows';
import { recordForViewer } from '@/lib/votesForViewer';
import { ROLE_RIGHTS, type Right } from '@/lib/auth/rights';
import decisionsTable from '../../../../../messages/el/decisionsTable.json';
import el from '../../../../../messages/el.json';

const mockMeetingData = jest.fn();
const mockOptions = jest.fn();

jest.mock('@/components/meetings/CouncilMeetingDataContext', () => ({ useCouncilMeetingData: () => mockMeetingData() }));
jest.mock('@/components/meetings/options/OptionsContext', () => ({ useTranscriptOptions: () => ({ options: mockOptions() }) }));
jest.mock('@/i18n/routing', () => ({ Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
jest.mock('@/components/AIGeneratedBadge', () => ({ AIGeneratedBadge: () => <span>ai-badge</span> }));
jest.mock('@/lib/analytics/capture', () => ({ captureEvent: jest.fn() }));

const PARTY = { id: 'ls', name: 'Λαϊκή Συσπείρωση' };
const MEMBERS = [
    { id: 'k', name: 'Καραβίδας Νικόλαος', name_short: 'Ν. Καραβίδας', roles: [{ partyId: PARTY.id, party: PARTY, startDate: null, endDate: null }] },
    { id: 'm', name: 'Μπαρμπέρης Γιάννης', name_short: 'Γ. Μπαρμπέρης', roles: [{ partyId: PARTY.id, party: PARTY, startDate: null, endDate: null }] },
    { id: 'l', name: 'Λάππας Βασίλειος', name_short: 'Β. Λάππας', roles: [] },
];

type VoteType = 'FOR' | 'AGAINST' | 'ABSTAIN';
const votesOf = (counts: Partial<Record<VoteType, string[]>>, forCount: number) => [
    ...Array.from({ length: forCount }, (_, i) => ({ voteType: 'FOR' as VoteType, person: { id: `for${i}` } })),
    ...Object.entries(counts).flatMap(([voteType, ids]) => ids.map(id => ({ voteType: voteType as VoteType, person: { id } }))),
];

const subject = (over: { votes?: ReturnType<typeof votesOf>; summary?: string | null; outcome?: string | null; withdrawn?: boolean; chosen?: string; nonAgendaReason?: 'outOfAgenda' | null; withdrawnOrNoDecisionSetByOffice?: boolean } = {}) => {
    const { votes = [], summary = null, chosen = null, ...rest } = over;
    return {
        id: 's1', name: 'Έγκριση προϋπολογισμού', agendaItemTitle: null, agendaItemIndex: 1, agendaSectionIndex: null,
        nonAgendaReason: null, withdrawn: false, noDecision: false, withdrawnOrNoDecisionSetByOffice: false, outcome: null, ...rest,
        decision: { decisionNumber: '12/2026', protocolNumber: null, pdfUrl: 'https://example.test/x.pdf', ada: null, summary, extractorVersion: '4' as string | null, enteredByOffice: chosen !== null, voteResultPhrase: chosen },
        votes,
        attendance: votes.map(vote => ({ person: vote.person, status: 'PRESENT' as const })),
    };
};

/** The text of each innermost block of the cell, a list item with the bullet that the list draws. */
function panelLines(): string[] {
    const row = screen.getAllByRole('row').find(r => within(r).queryByText('Έγκριση προϋπολογισμού'))!;
    const cell = within(row).getAllByRole('cell').at(-1)!;
    return [...cell.querySelectorAll('div, p, li')]
        .filter(block => !block.querySelector('div, p, li'))
        .map(block => `${block.tagName === 'LI' ? '• ' : ''}${block.textContent}`);
}

const NO_RIGHTS: ReadonlySet<Right> = new Set();

function renderPanel(item: unknown, rights: ReadonlySet<Right>) {
    mockMeetingData.mockReturnValue({
        meeting: { id: 'm1', cityId: 'zografou', dateTime: new Date('2026-07-21T16:00:00Z'), administrativeBody: { type: 'council' } },
        city: { id: 'zografou' }, subjects: [item].flat(), people: MEMBERS,
    });
    mockOptions.mockReturnValue({ editsAllowed: rights.has('admin'), can: (right: Right) => rights.has(right) });
    render(
        <NextIntlClientProvider locale="el" timeZone="Europe/Athens" messages={{ decisionsTable, Subject: el.Subject }}>
            <DecisionsTablePanel open onOpenChange={() => {}} />
        </NextIntlClientProvider>,
    );
}

/** The cell in both outputs. The Word file gets the rows that the panel has: the names only where the viewer sees them. */
function bothOutputs(item: ReturnType<typeof subject>, { editsAllowed }: { editsAllowed: boolean }) {
    renderPanel(item, editsAllowed ? ROLE_RIGHTS.admin : NO_RIGHTS);
    const voters = new Map(MEMBERS.map(({ id, name, name_short, roles }) => [id, {
        name, surname: name_short.split(' ')[1], partyId: roles[0]?.party.id ?? null, partyName: roles[0]?.party.name ?? null,
    }]));
    const { rows: [row] } = buildDecisionTable([{
        ...item,
        decision: { ...item.decision, entered: item.decision.enteredByOffice },
        votes: item.votes.map(v => ({ voteType: v.voteType, personId: v.person.id })),
        presence: item.attendance.map(a => ({ personId: a.person.id, status: a.status })),
    }], editsAllowed ? { voters, groupByParty: true } : undefined);
    return { panel: panelLines(), word: wordCellLines(row) };
}

describe('the «Περίληψη - Ψηφοφορία» cell in the panel and in the Word file (issue 1029, G20)', () => {
    it('prints no counts on a unanimous row', () => {
        const { panel, word } = bothOutputs(subject({ votes: votesOf({}, 8) }), { editsAllowed: false });
        expect(panel).toEqual(['Εγκρίθηκε ομόφωνα']);
        expect(panel).toEqual(word);
    });

    it('prints the dash of a decision that nobody read, and says why in the panel', () => {
        const item = subject();
        const { panel, word } = bothOutputs({ ...item, decision: { ...item.decision, extractorVersion: null } }, { editsAllowed: false });
        expect(panel).toEqual(['—']);
        expect(panel).toEqual(word);
        expect(screen.getByTitle('Δεν έχουμε ακόμη το αποτέλεσμα')).toBeInTheDocument();
    });

    it('prints no counts on a row that the office entered as a majority before any roll call', () => {
        const { panel, word } = bothOutputs(subject({ chosen: 'Κατά πλειοψηφία' }), { editsAllowed: false });
        expect(panel).toEqual(['Εγκρίθηκε κατά πλειοψηφία']);
        expect(panel).toEqual(word);
    });

    it('prints no counts on a row that the office entered as unanimous before any roll call', () => {
        const { panel, word } = bothOutputs(subject({ chosen: 'Ομόφωνα' }), { editsAllowed: false });
        expect(panel).toEqual(['Εγκρίθηκε ομόφωνα']);
        expect(panel).toEqual(word);
    });

    it('keeps the counts on a majority row with no names, and names nobody to a reader', () => {
        const { panel, word } = bothOutputs(subject({ votes: votesOf({ AGAINST: ['k', 'm'], ABSTAIN: ['l'] }, 8) }), { editsAllowed: false });
        expect(panel).toEqual(['Εγκρίθηκε κατά πλειοψηφία (8 υπέρ, 2 κατά, 1 λευκό)']);
        expect(panel).toEqual(word);
    });

    it('prints the names in the place of the counts to a person who edits the city', () => {
        const { panel, word } = bothOutputs(subject({ summary: 'Εγκρίνει.', votes: votesOf({ AGAINST: ['k', 'm'], ABSTAIN: ['l'] }, 8) }), { editsAllowed: true });
        expect(panel).toEqual([
            'Εγκρίθηκε κατά πλειοψηφία',
            'Εγκρίνει.',
            'ΚΑΤΑ ψήφισαν',
            '• Λαϊκή Συσπείρωση (κ.κ. Καραβίδας, Μπαρμπέρης)',
            'ΛΕΥΚΟ ψήφισε',
            '• Λάππας Βασίλειος',
        ]);
        expect(panel).toEqual(word);
    });

    it('labels a summary from the discussion', () => {
        const { panel, word } = bothOutputs(subject({ outcome: 'Ενέκρινε την αναμόρφωση.', votes: votesOf({}, 8) }), { editsAllowed: false });
        expect(panel).toEqual(['Εγκρίθηκε ομόφωνα', 'Ενέκρινε την αναμόρφωση. · Από τη συζήτηση']);
        expect(panel).toEqual(word);
    });

    it.each([
        [null, false, 'Αποσύρθηκε'],
        ['outOfAgenda' as const, false, 'Δεν εγκρίθηκε'],
        // The office marks an item that was withdrawn; summarize, one that the body did not accept as urgent.
        ['outOfAgenda' as const, true, 'Αποσύρθηκε'],
    ])('prints only the label of a withdrawn item (register: %s, set by the office: %s)', (nonAgendaReason, withdrawnOrNoDecisionSetByOffice, label) => {
        const { panel, word } = bothOutputs(subject({ withdrawn: true, nonAgendaReason, withdrawnOrNoDecisionSetByOffice, summary: 'Εγκρίνει.', votes: votesOf({}, 8) }), { editsAllowed: true });
        expect(panel).toEqual([label]);
        expect(panel).toEqual(word);
    });
});

describe('the first column in the panel (issue 1029, G20)', () => {
    const outOfAgenda = (id: string) => ({ ...subject({ nonAgendaReason: 'outOfAgenda' }), id, name: `Έκτακτο ${id}`, agendaItemIndex: null });
    const agenda = (n: number) => ({ ...subject(), id: `a${n}`, name: `Θέμα ${n}`, agendaItemIndex: n });
    const firstCells = () => screen.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0].textContent);
    // `DecisionsTableDocx.test.ts` has the same case for the Word file.
    it('numbers the items out of the agenda from 1, and the agenda by its own numbers', () => {
        renderPanel([agenda(1), outOfAgenda('x'), agenda(2), outOfAgenda('y')], NO_RIGHTS);
        expect(firstCells()).toEqual(['1', '2', '1', '2']);
    });

    it.each([['only items out of the agenda', [outOfAgenda('x')], 1], ['only the agenda', [agenda(1)], 0]])('has a heading over a table with %s: %s', (_, items, headings) => {
        renderPanel(items, NO_RIGHTS);
        expect(screen.queryAllByText(decisionsTable.sectionOutOfAgenda)).toHaveLength(headings);
        expect(screen.queryAllByText(decisionsTable.sectionAgenda)).toHaveLength(0);
    });
});

describe('the note that a model wrote the text', () => {
    it.each([
        ['only the office wrote a «Περίληψη»', [subject({ summary: 'Εγκρίνει.', chosen: 'Ομόφωνα' })], 0],
        ['a document gave one too', [subject({ summary: 'Εγκρίνει.', chosen: 'Ομόφωνα' }), { ...subject({ summary: 'Από το έγγραφο.' }), id: 's2' }], 1],
        ['the discussion gave one', [subject({ outcome: 'Ενέκρινε.' })], 1],
    ])('when %s: %s', (_, items, notes) => {
        renderPanel(items, NO_RIGHTS);
        expect(screen.queryAllByText('ai-badge')).toHaveLength(notes);
    });
});

describe('the panel of a viewer who enters the names', () => {
    it('prints the names to the role «Πρακτικά», which has `records.edit` and not `admin`', () => {
        expect(ROLE_RIGHTS.records.has('admin')).toBe(false);
        renderPanel(subject({ votes: votesOf({ AGAINST: ['k', 'm'], ABSTAIN: ['l'] }, 8) }), ROLE_RIGHTS.records);
        expect(panelLines()).toEqual([
            'Εγκρίθηκε κατά πλειοψηφία',
            'ΚΑΤΑ ψήφισαν',
            '• Λαϊκή Συσπείρωση (κ.κ. Καραβίδας, Μπαρμπέρης)',
            'ΛΕΥΚΟ ψήφισε',
            '• Λάππας Βασίλειος',
        ]);
    });
});

describe('the panel of a viewer who does not see the names', () => {
    const votes = votesOf({ AGAINST: ['k', 'm'], ABSTAIN: ['l'] }, 8).map(vote => ({ ...vote, person: { name: vote.person.id, ...vote.person } }));
    const item = { ...subject({ summary: 'Εγκρίνει.' }), votes, attendance: votes.map(({ person }) => ({ person, status: 'PRESENT' as const })) };
    const readerCell = ['Εγκρίθηκε κατά πλειοψηφία (8 υπέρ, 2 κατά, 1 λευκό)', 'Εγκρίνει.'];

    it('has the result, the counts and the «Περίληψη» from the rows with no person that a reader gets', () => {
        renderPanel(recordForViewer(item, false), NO_RIGHTS);
        expect(panelLines()).toEqual(readerCell);
        expect(screen.queryByRole('button', { name: decisionsTable.export })).toBeNull();
    });

    it('names nobody also when the viewer has each right but the one for the names, and the rows hold the persons', () => {
        renderPanel(item, new Set([...ROLE_RIGHTS.admin].filter(right => right !== 'records.edit')));
        expect(panelLines()).toEqual(readerCell);
        const text = document.body.textContent!;
        for (const word of [PARTY.name, ...MEMBERS.flatMap(({ name }) => name.split(' '))]) expect(text).not.toContain(word);
    });
});
