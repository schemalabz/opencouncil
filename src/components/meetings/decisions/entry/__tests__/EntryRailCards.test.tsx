import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { ProtocolNumberField } from '../EntryRailCards';
import admin from '../../../../../../messages/el/admin.json';

const mockSetNumber = jest.fn();
// The Server Actions load next/cache, which jsdom cannot.
jest.mock('@/lib/actions/meetingEntry', () => ({
    setDecisionsTableProtocolNumber: (...args: unknown[]) => mockSetNumber(...args),
    saveItemEntry: jest.fn(),
    clearItemEntry: jest.fn(),
}));

/** The saves in flight: the test answers each one when it wants. */
let saves: Array<{ sent: string; answer: (ok?: boolean) => Promise<void> }>;

beforeEach(() => {
    saves = [];
    mockSetNumber.mockReset().mockImplementation((_city: string, _meeting: string, sent: string) => new Promise(resolve => {
        saves.push({
            sent,
            answer: async (ok = true) => act(async () => {
                resolve(ok ? { ok: true, entry: { protocolNumber: sent.trim() || null } } : { ok: false, code: 'invalid' });
            }),
        });
    }));
});

/** The page: it holds the stored value, and takes the new one from the answer of a save. */
function Page() {
    const [stored, setStored] = useState<string | null>(null);
    return (
        <NextIntlClientProvider locale="el" messages={{ admin }}>
            <ProtocolNumberField
                cityId="c1"
                meetingId="m1"
                value={stored}
                missingNumbers={0}
                onChanged={async result => { if (result.ok) setStored(result.entry.protocolNumber); }}
            />
            <button type="button" onClick={() => setStored('from elsewhere')}>refresh</button>
            <output>{stored}</output>
        </NextIntlClientProvider>
    );
}

const field = () => screen.getByLabelText(admin.decisionsPage.entry.protocolLabel);

describe('ProtocolNumberField', () => {
    it('keeps the text that a person types during a save', async () => {
        const user = userEvent.setup();
        render(<Page />);
        await user.type(field(), '12{Enter}');
        await user.type(field(), '34');
        await saves[0].answer();

        expect(screen.getByRole('status')).toHaveTextContent('12');
        expect(field()).toHaveValue('1234');
    });

    it('saves the text of a person who leaves the field during a save', async () => {
        const user = userEvent.setup();
        render(<Page />);
        await user.type(field(), '12{Enter}');
        await user.type(field(), '34');
        await user.tab();
        expect(saves).toHaveLength(1);
        await saves[0].answer();
        await waitFor(() => expect(saves.map(s => s.sent)).toEqual(['12', '1234']));
        await saves[1].answer();

        expect(screen.getByRole('status')).toHaveTextContent('1234');
        expect(field()).toHaveValue('1234');
    });

    it('sends one save for Enter and then a click elsewhere', async () => {
        const user = userEvent.setup();
        render(<Page />);
        await user.type(field(), '12{Enter}');
        await user.tab();
        await saves[0].answer();

        expect(saves).toHaveLength(1);
    });

    it('keeps the text of a refused save', async () => {
        const user = userEvent.setup();
        render(<Page />);
        await user.type(field(), '12{Enter}');
        await saves[0].answer(false);

        expect(field()).toHaveValue('12');
    });

    it('shows a stored value that changes while the person types nothing', async () => {
        const user = userEvent.setup();
        render(<Page />);
        await user.type(field(), '12{Enter}');
        await saves[0].answer();
        await user.click(screen.getByText('refresh'));

        expect(field()).toHaveValue('from elsewhere');
    });
});
