import { render, screen } from '@testing-library/react';
import { MinutesPreviewContent } from '../MinutesPreviewContent';
import { committeeWithSubstitute, councilWithAbsentPresident, youthCouncilWithAbsentMember } from '@/lib/minutes/__tests__/rollCallFixtures';
import type { MinutesMember } from '@/lib/minutes/types';

/** The on-screen minutes draw the same roll call as the DOCX; pinned markup for both body types. */
describe('MinutesPreviewContent roll call', () => {
    it('draws a committee the mayor presides, with a substitute sitting in', () => {
        const { container } = render(<MinutesPreviewContent data={committeeWithSubstitute()} />);
        expect(container.innerHTML).toMatchSnapshot();
    });

    it('draws a council with the mayor apart and the president absent', () => {
        const { container } = render(<MinutesPreviewContent data={councilWithAbsentPresident()} />);
        expect(container.innerHTML).toMatchSnapshot();
    });

    it('draws a youth council with «ΜΕΛΗ» over its list and no ΔΗΜΑΡΧΟΣ line', () => {
        const { container } = render(<MinutesPreviewContent data={youthCouncilWithAbsentMember()} />);
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('ΜΕΛΗ (3)');
        expect(container.textContent).not.toContain('ΔΗΜΑΡΧΟΣ');
        expect(screen.getByText('ΠΡΟΕΔΡΟΣ:').parentElement!.textContent).toBe('ΠΡΟΕΔΡΟΣ: Νεανίδη Μαρία');
        expect(screen.getByText(/απουσίαζαν οι/).textContent)
            .toBe('Κατά την έναρξη της συνεδρίασης απουσίαζαν οι Παιδάκη Ελένη (1)');
    });

    it('draws the lines the DOCX prints when the president was absent and someone else presided', () => {
        const data = councilWithAbsentPresident();
        data.councilComposition!.presidedBy = { name: 'Παπαγιαννάκη Νίκη', personId: 'p3' };
        render(<MinutesPreviewContent data={data} />);
        expect(screen.getByText('ΠΡΟΕΔΡΟΣ:').parentElement!.textContent)
            .toBe('ΠΡΟΕΔΡΟΣ: Παπαγιαννάκη Νίκη (λόγω απουσίας της ΠΡΟΕΔΡΟΥ Καραγιάννη Τάνια)');
        expect(screen.getByText(/απουσίαζαν οι/).textContent)
            .toBe('Κατά την έναρξη της συνεδρίασης απουσίαζαν οι Καραγιάννη Τάνια (ΠΡΟΕΔΡΟΣ), Λαμπρόπουλος Παναγιώτης (2)');
    });
});

/** The attendance of a committee is the table that the DOCX prints (#1058). */
describe('MinutesPreviewContent attendance table of a committee', () => {
    const cellLines = (cell: HTMLElement) => [...cell.querySelectorAll('p')].map(p => p.textContent);

    it('draws one table: the present members on the left, the absent members on the right, and no party', () => {
        const { container } = render(<MinutesPreviewContent data={committeeWithSubstitute()} />);
        expect(screen.getAllByRole('columnheader').map(th => th.textContent)).toEqual(['Παρόντες (4)', 'Απόντες (1)']);
        expect(screen.getAllByRole('cell').map(cellLines)).toEqual([
            ['Μαλτέζος Ιωάννης', 'Πετσέλης Χρήστος', 'Λιόλιος Αντώνης', 'Δημάκης Γιώργος (αναπλ. μέλος)'],
            ['Κολεβέντης Φώτιος'],
        ]);
        expect(container.textContent).not.toMatch(/ΠΑΡΟΝΤΑ ΜΕΛΗ|ΑΠΟΝΤΑ ΜΕΛΗ|Άργος Πρώτα|Νέα Πνοή/);
    });

    it('keeps the two columns when no member is absent', () => {
        const data = committeeWithSubstitute();
        data.absentMembers = [];
        render(<MinutesPreviewContent data={data} />);
        expect(screen.getAllByRole('columnheader').map(th => th.textContent)).toEqual(['Παρόντες (5)', 'Απόντες (0)']);
        expect(cellLines(screen.getAllByRole('cell')[1])).toEqual([]);
    });

    it('draws no table for a committee meeting with no attendance, as the DOCX', () => {
        const data = committeeWithSubstitute();
        data.absentMembers = null;
        render(<MinutesPreviewContent data={data} />);
        expect(screen.queryByRole('table')).toBeNull();
        expect(screen.getByText('ΠΡΟΕΔΡΟΣ:').parentElement!.textContent).toBe('ΠΡΟΕΔΡΟΣ: Μαλτέζος Ιωάννης (ΔΗΜΑΡΧΟΣ)');
    });
});

describe('MinutesPreviewContent vote result from the phrase', () => {
    const member = (personId: string, name: string): MinutesMember =>
        ({ personId, name, party: null, partyLabel: null });

    it('prints the phrase and still names the dissenters and the absent members', () => {
        const data = councilWithAbsentPresident();
        data.subjects = [{
            subjectId: 'subject-1',
            agendaItemIndex: 1,
            agendaSectionIndex: null,
            nonAgendaReason: null,
            withdrawn: false,
            withdrawnOrNoDecisionSetByOffice: false,
            noDecision: false,
            name: 'Έγκριση προϋπολογισμού',
            discussedWith: null,
            discussedElsewhere: null,
            decision: null,
            presidedBy: null,
            attendance: null,
            voteResult: {
                forMembers: [],
                againstMembers: [member('p2', 'Βήτα Βασίλης')],
                abstainMembers: [member('p3', 'Γάμμα Γιώργος')],
                presentMembers: [member('p4', 'Δέλτα Δήμητρα')],
                didNotVoteMembers: [],
                absentMembers: [member('p5', 'Έψιλον Ελένη')],
                fromPhraseOnly: true,
                outcome: 'majority',
                phrase: 'Κατά πλειοψηφία με ΥΠΕΡ: 7 ψήφους, ΚΑΤΑ 1, ΛΕΥΚΟ 1',
            },
            discussion: { kind: 'none', seconds: 0, start: null },
            preDiscussionEntries: [],
            transcriptEntries: [],
        }];
        render(<MinutesPreviewContent data={data} />);
        expect(screen.getByText('Κατά πλειοψηφία')).toBeTruthy();
        expect(screen.getByText('ΚΑΤΑ (1):').parentElement!.textContent).toBe('ΚΑΤΑ (1): Βήτα Βασίλης');
        expect(screen.getByText('ΛΕΥΚΑ (1):').parentElement!.textContent).toBe('ΛΕΥΚΑ (1): Γάμμα Γιώργος');
        expect(screen.getByText('ΠΑΡΩΝ (1):').parentElement!.textContent).toBe('ΠΑΡΩΝ (1): Δέλτα Δήμητρα');
        expect(screen.getByText('ΑΠΟΝΤΕΣ (1):').parentElement!.textContent).toBe('ΑΠΟΝΤΕΣ (1): Έψιλον Ελένη');
        expect(screen.queryByText(/^ΥΠΕΡ \(/)).toBeNull();
    });
});
