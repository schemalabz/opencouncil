import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { OutOfAgendaCard } from '../OutOfAgendaControls';
import el from '../../../../../../messages/el.json';
import admin from '../../../../../../messages/el/admin.json';

const text = admin.decisionsPage.entry;
const onRemove = jest.fn(async () => undefined);

beforeEach(() => jest.clearAllMocks());

type Own = React.ComponentProps<typeof OutOfAgendaCard>['answer']['own'][number];
const openConfirmation = async (over: Partial<Own> = {}) => {
    render(
        <NextIntlClientProvider locale="el" messages={{ admin, Common: el.Common }}>
            <OutOfAgendaCard
                answer={{
                    done: true, detail: '', none: false,
                    own: [{ id: 's1', title: 'Επιχορήγηση', movesTo: '1 · Θέμα', changes: [] }, { id: 's2', title: 'Ψήφισμα', movesTo: '1 · Θέμα', changes: [], ...over }],
                    onNone: jest.fn(), onUndoNone: jest.fn(), onAdd: jest.fn(), onRemove,
                }}
            />
        </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: `${text.remove}: Ψήφισμα` }));
};

describe('the removal of an out-of-agenda item', () => {
    it('names the item and removes nothing before the confirmation', async () => {
        await openConfirmation();
        expect(onRemove).not.toHaveBeenCalled();
        expect(within(screen.getByRole('dialog')).getByText('Ψήφισμα')).toBeInTheDocument();
    });

    it('removes that item once after the confirmation, and closes the dialog', async () => {
        await openConfirmation();
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: text.removeItemTitle }));
        expect(onRemove).toHaveBeenCalledTimes(1);
        expect(onRemove).toHaveBeenCalledWith('s2');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('names the members whose arrival or departure moves, and the item it moves to', async () => {
        await openConfirmation({ changes: [{ name: 'Άννα Αλεξίου', kind: 'ARRIVAL' }, { name: 'Ζωή Ζήση', kind: 'DEPARTURE' }] });
        expect(screen.getByRole('dialog')).toHaveTextContent('περνούν στο θέμα «1 · Θέμα». Αφορά: Άννα Αλεξίου (προσέλευση), Ζωή Ζήση (αποχώρηση).');
    });

    it('says that they are deleted when no item follows, and names nobody when there are none', async () => {
        await openConfirmation({ movesTo: null });
        expect(screen.getByRole('dialog')).toHaveTextContent(text.removeItemLast);
        expect(screen.getByRole('dialog')).not.toHaveTextContent('Αφορά:');
    });

    it('keeps the item on cancel', async () => {
        await openConfirmation();
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: el.Common.cancel }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(onRemove).not.toHaveBeenCalled();
    });
});
