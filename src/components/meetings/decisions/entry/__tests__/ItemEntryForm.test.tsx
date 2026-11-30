import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { EntryPick } from '@/lib/zod-schemas/meetingEntry';
import { ItemEntryForm } from '../ItemEntryForm';
import admin from '../../../../../../messages/el/admin.json';
import decisionsTable from '../../../../../../messages/el/decisionsTable.json';

// The Server Actions load next/cache, which jsdom cannot.
jest.mock('@/lib/actions/meetingEntry', () => ({ saveAttendance: jest.fn(), saveItemEntry: jest.fn(), clearItemEntry: jest.fn() }));

const IDS = ['a', 'b', 'c', 'd'];
const members = new Map(IDS.map(id => [id, { id, name: id.toUpperCase(), partyId: null, onBody: true }]));
const pick = (vote: EntryPick['vote'], ...ids: string[]): EntryPick[] => ids.map(personId => ({ kind: 'person', personId, vote }));

const renderForm = (outcome: 'unanimous' | 'majority', picks: EntryPick[], present: ReadonlySet<string> | null = new Set(IDS)) => render(
    <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable }}>
        <ItemEntryForm
            cityId="c1"
            meetingId="m1"
            subject={{ id: 's1', label: 'θέμα 1', title: 'Θέμα' }}
            saved={{ number: '', outcome, summary: '', picks }}
            initialNumber=""
            present={present}
            members={members}
            parties={[]}
            hasEntry={false}
            hasNext={false}
            linkedNumber={null}
            onSaved={jest.fn(async () => undefined)}
            onClose={jest.fn()}
            toList={null}
            toAda={null}
            toManual={jest.fn()}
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
