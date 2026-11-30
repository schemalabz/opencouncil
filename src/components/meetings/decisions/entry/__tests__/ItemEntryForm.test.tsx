import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { EntryPick } from '@/lib/zod-schemas/meetingEntry';
import { clearItemEntry } from '@/lib/actions/meetingEntry';
import { ItemEntryForm } from '../ItemEntryForm';
import el from '../../../../../../messages/el.json';
import admin from '../../../../../../messages/el/admin.json';
import decisionsTable from '../../../../../../messages/el/decisionsTable.json';

// The Server Actions load next/cache, which jsdom cannot.
jest.mock('@/lib/actions/meetingEntry', () => ({ saveAttendance: jest.fn(), saveItemEntry: jest.fn(), clearItemEntry: jest.fn() }));

const IDS = ['a', 'b', 'c', 'd'];
const members = new Map(IDS.map(id => [id, { id, name: id.toUpperCase(), partyId: null, onBody: true }]));
const pick = (vote: EntryPick['vote'], ...ids: string[]): EntryPick[] => ids.map(personId => ({ kind: 'person', personId, vote }));

const text = admin.decisionsPage.entry;
const onSaved = jest.fn(async () => undefined);
const mockClear = jest.mocked(clearItemEntry);

beforeEach(() => jest.clearAllMocks());

const renderForm = (outcome: 'unanimous' | 'majority', picks: EntryPick[], present: ReadonlySet<string> | null = new Set(IDS), hasEntry = false, over: Partial<React.ComponentProps<typeof ItemEntryForm>> = {}) => render(
    <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable, Common: el.Common }}>
        <ItemEntryForm
            cityId="c1"
            meetingId="m1"
            subject={{ id: 's1', label: 'θέμα 1', title: 'Θέμα' }}
            saved={{ number: '', outcome, summary: '', picks }}
            initialNumber=""
            present={present}
            members={members}
            parties={[]}
            hasEntry={hasEntry}
            hasNext={false}
            linkedNumber={null}
            changes={[]}
            orderByNumbers={false}
            groupByParty
            onSaved={onSaved}
            onClose={jest.fn()}
            toList={null}
            toAda={null}
            toManual={jest.fn()}
            {...over}
        />
    </NextIntlClientProvider>,
);

/** The first line under «Έτσι θα γραφτεί στον πίνακα αποφάσεων». */
const previewResult = () => screen.getByText(admin.decisionsPage.entry.previewLabel).nextElementSibling?.textContent;

describe('ItemEntryForm — the result in the preview', () => {
    it.each([
        ['a tie', pick('AGAINST', 'a', 'b'), 'Δεν εγκρίθηκε (2 κατά, 2 υπέρ)'],
        ['all κατά', pick('AGAINST', ...IDS), 'Δεν εγκρίθηκε (4 κατά, 0 υπέρ)'],
        ['one κατά, the rest λευκό', [...pick('AGAINST', 'a'), ...pick('ABSTAIN', 'b', 'c', 'd')], 'Δεν εγκρίθηκε (1 κατά, 0 υπέρ)'],
        ['more υπέρ than κατά', pick('AGAINST', 'a'), 'Εγκρίθηκε κατά πλειοψηφία'],
    ])('%s', (_, picks, line) => {
        renderForm('majority', picks);
        expect(previewResult()).toBe(line);
    });

    it('is the result that the office chose while no roll call exists', () => {
        renderForm('majority', pick('AGAINST', ...IDS), null);
        expect(previewResult()).toBe('Εγκρίθηκε κατά πλειοψηφία');
    });

    it('stays unanimous with λευκό votes beside υπέρ', () => {
        renderForm('unanimous', pick('ABSTAIN', 'a'));
        expect(previewResult()).toBe('Εγκρίθηκε ομόφωνα');
    });
});

describe('ItemEntryForm — the names in the preview', () => {
    const parties = [{ id: 'x', name: 'Παράταξη Χ', colorHex: '#000000' }];
    const body = (n: number) => new Map(Array.from({ length: n + 4 }, (_, i): [string, { id: string; name: string; partyId: string | null; onBody: boolean }] => {
        const id = i < n ? `x${i + 1}` : `other${i}`;
        return [id, { id, name: id.toUpperCase(), partyId: i < n ? 'x' : null, onBody: true }];
    }));
    const party: EntryPick = { kind: 'party', partyId: 'x', vote: 'AGAINST' };
    const lines = () => [...screen.getByText(text.previewLabel).parentElement!.children].slice(1).map(line => line.textContent);
    const show = (n: number, picks: EntryPick[], over = {}) => renderForm('majority', picks, new Set(body(n).keys()), false, { members: body(n), parties, ...over });

    it('names a member who voted otherwise than a picked party under that vote alone', () => {
        show(3, [party, ...pick('ABSTAIN', 'x2')]);
        expect(lines()).toEqual(['Εγκρίθηκε κατά πλειοψηφία', `${text.vote.AGAINST}: X1 (Παράταξη Χ), X3 (Παράταξη Χ)`, `${text.vote.ABSTAIN}: X2 (Παράταξη Χ)`]);
    });

    it('names each of the others of a large party too', () => {
        show(8, [party, ...pick('ABSTAIN', 'x2')]);
        expect(lines()[1]).toBe(`${text.vote.AGAINST}: ${[1, 3, 4, 5, 6, 7, 8].map(i => `X${i} (Παράταξη Χ)`).join(', ')}`);
    });

    it('names no vote of a party whose only member voted otherwise', () => {
        show(1, [party, ...pick('ABSTAIN', 'x1')]);
        expect(lines()).toEqual(['Εγκρίθηκε ομόφωνα', `${text.vote.ABSTAIN}: Παράταξη Χ (X1)`]);
    });

    it.each([[3, 'X1, X2, X3'], [8, '8 παρόντες στο θέμα']])('keeps a party of %s that voted as one on one line', (n, who) => {
        show(n, [party], { present: new Set([...body(n).keys(), ...Array.from({ length: 9 }, (_, i) => `more${i}`)]) });
        expect(lines()[1]).toBe(`${text.vote.AGAINST}: Παράταξη Χ (${who})`);
    });

    it('names the party by its members on the body before a roll call exists', () => {
        show(3, [party], { present: null });
        expect(lines()[1]).toBe(`${text.vote.AGAINST}: Παράταξη Χ (X1, X2, X3)`);
    });

    it('names each member alone on a body whose πίνακας names no party', () => {
        show(3, [party], { groupByParty: false });
        expect(lines()[1]).toBe(`${text.vote.AGAINST}: X1 (Παράταξη Χ), X2 (Παράταξη Χ), X3 (Παράταξη Χ)`);
    });
});

describe('ItemEntryForm — the number that the search offers', () => {
    const tree = (initialNumber: string, saved = '') => (
        <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable, Common: el.Common }}>
            <ItemEntryForm
                cityId="c1" meetingId="m1" subject={{ id: 's1', label: 'θέμα 1', title: 'Θέμα' }} saved={{ number: saved, outcome: null, summary: '', picks: [] }}
                initialNumber={initialNumber} present={null} members={members} parties={[]} hasEntry={false} hasNext={false} linkedNumber={null} changes={[]}
                orderByNumbers={false} groupByParty onSaved={onSaved} onClose={jest.fn()} toList={null} toAda={null} toManual={jest.fn()}
            />
        </NextIntlClientProvider>
    );

    const field = () => screen.getByRole('textbox', { name: new RegExp(text.numberLabel) });

    it.each([['saved', '643'], ['typed', '']])('leaves the %s number of the office when the search goes through that number', async (_, saved) => {
        const { rerender } = render(tree('', saved));
        if (!saved) await userEvent.type(field(), '643');
        for (const search of ['6', '64', '643', '6431', '643', '']) {
            rerender(tree(search, saved));
            expect(field()).toHaveValue('643');
        }
        await userEvent.clear(field());
        rerender(tree('9', saved));
        expect(field()).toHaveValue('');
    });

    it('comes into the open form, and never over a number that the office typed there', async () => {
        const { rerender } = render(tree(''));
        rerender(tree('6')); rerender(tree('63'));
        expect(field()).toHaveValue('63');
        await userEvent.type(field(), '7');
        rerender(tree('9'));
        expect(field()).toHaveValue('637');
    });
});

describe('ItemEntryForm — an arrival or a departure at the item', () => {
    const changes = [{ name: 'Άννα Αλεξίου', kind: 'DEPARTURE' as const }, { name: 'Ζωή Ζήση', kind: 'ARRIVAL' as const }];
    const choose = (outcome: 'withdrawn' | 'none' | 'unanimous') => userEvent.click(screen.getByRole('button', { name: new RegExp(`^${text.outcome[outcome]}`) }));

    it('is named, with the request to check the attendance, when the office marks the item withdrawn', async () => {
        renderForm('unanimous', [], undefined, false, { changes });
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        await choose('withdrawn');
        expect(screen.getByRole('status')).toHaveTextContent('Σε αυτό το θέμα έχετε δηλώσει: Άννα Αλεξίου (αποχώρηση), Ζωή Ζήση (προσέλευση).');
        expect(screen.getByRole('status')).toHaveTextContent('αυτό μετράει από το επόμενο θέμα που συζητήθηκε. Μετά την αποθήκευση, ελέγξτε τις παρουσίες.');
        await choose('unanimous');
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it.each([[true, 1], [false, 0]])('is named for an item with no decision only when the numbers give the order (%s)', async (orderByNumbers, notices) => {
        renderForm('unanimous', [], undefined, false, { changes, orderByNumbers });
        await choose('none');
        expect(screen.queryAllByRole('status')).toHaveLength(notices);
    });

    it.each(['withdrawn', 'none'] as const)('says that the place is an estimate when the numbers give the order, for %s', async outcome => {
        renderForm('unanimous', [], undefined, false, { changes, orderByNumbers: true });
        await choose(outcome);
        expect(screen.getByRole('status')).toHaveTextContent('υπολογίζεται κατά προσέγγιση. Μετά την αποθήκευση, ελέγξτε τις παρουσίες.');
    });

    it('gives no notice when nobody arrived or left at the item', async () => {
        renderForm('unanimous', [], undefined, false, { orderByNumbers: true });
        await choose('withdrawn');
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
});

describe('ItemEntryForm — «Αναίρεση καταχώρισης»', () => {
    const openConfirmation = async () => {
        renderForm('unanimous', [], undefined, true);
        await userEvent.click(screen.getByRole('button', { name: text.clearEntry }));
    };

    it('names the item and deletes nothing before the confirmation', async () => {
        await openConfirmation();
        expect(mockClear).not.toHaveBeenCalled();
        expect(within(screen.getByRole('dialog')).getByText('Θέμα')).toBeInTheDocument();
    });

    it('takes the entry back once after the confirmation, and closes the dialog', async () => {
        const refused = { ok: false, code: 'fromDocument' } as const;
        mockClear.mockResolvedValue(refused);
        await openConfirmation();
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: text.clearEntry }));
        expect(mockClear).toHaveBeenCalledTimes(1);
        expect(mockClear).toHaveBeenCalledWith('c1', 'm1', 's1');
        expect(onSaved).toHaveBeenCalledWith(refused, false);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('keeps the entry on cancel', async () => {
        await openConfirmation();
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: el.Common.cancel }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mockClear).not.toHaveBeenCalled();
    });
});

it('calls the text under the result by the name that the column of the πίνακας has', async () => {
    renderForm('unanimous', []);
    await userEvent.click(screen.getByRole('button', { name: '+ Προσθήκη περίληψης' }));
    expect(screen.getByRole('textbox', { name: /^Περίληψη/ })).toBeInTheDocument();
});
