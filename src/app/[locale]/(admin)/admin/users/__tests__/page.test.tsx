import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserWithRelations } from '@/lib/db/users';
import UsersPage from '../page';

// The page's own job is the paging of the table: the rows, the dashboards and
// the dialogs are drawn by components that are not under test.
jest.mock('@/components/admin/users/analytics-dashboard', () => ({ AnalyticsDashboard: () => null }));
jest.mock('@/components/admin/users/user-stats', () => ({ UserStats: () => null }));
jest.mock('@/components/admin/users/expandable-user-row', () => ({
    ExpandableUserRow: ({ user, onEdit }: { user: UserWithRelations; onEdit: (user: UserWithRelations) => void }) => (
        <tr><td><button onClick={() => onEdit(user)}>{user.email}</button></td></tr>
    ),
}));
jest.mock('@/components/admin/users/user-dialog', () => ({
    UserDialog: ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) =>
        open ? <button onClick={() => onOpenChange(false)}>close dialog</button> : null,
}));
jest.mock('@/hooks/use-toast', () => ({ toast: jest.fn() }));

const usersOf = (count: number) => Array.from({ length: count }, (_, i) => ({
    id: `u${i}`,
    email: `user-${i}@example.com`,
    name: null,
    onboarded: true,
    allowProductUpdates: false,
    notificationPreferences: [],
    petitions: [],
    createdAt: '2026-01-01T00:00:00.000Z',
}));

let users = usersOf(0);

beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => users })) as unknown as typeof fetch;
});

describe('UsersPage paging', () => {
    it('pages the table, 20 users a page', async () => {
        users = usersOf(45);
        render(<UsersPage />);

        await screen.findByText('user-0@example.com');
        await userEvent.click(screen.getByRole('button', { name: /next/i }));

        expect(await screen.findByText('user-20@example.com')).toBeInTheDocument();
        expect(screen.queryByText('user-0@example.com')).not.toBeInTheDocument();
    });

    it('shows the last page that exists when the list shrinks under the open page', async () => {
        users = usersOf(41);
        render(<UsersPage />);

        await screen.findByText('user-0@example.com');
        await userEvent.click(screen.getByRole('button', { name: /next/i }));
        await userEvent.click(await screen.findByRole('button', { name: /next/i }));
        // Page 3 holds the 41st user alone. A refresh with one user fewer leaves 2 pages.
        await userEvent.click(await screen.findByText('user-40@example.com'));
        users = usersOf(40);
        await userEvent.click(screen.getByText('close dialog'));

        await waitFor(() => expect(screen.queryByText('user-40@example.com')).not.toBeInTheDocument());
        expect(screen.getByText('user-39@example.com')).toBeInTheDocument();
    });
});

const ATHENS = { id: 'athens', name: 'Athens' };
const CHANIA = { id: 'chania', name: 'Chania' };
type PageUser = ReturnType<typeof usersOf>[number];
const cityUser = (email: string, relations: { petitionCity?: { id: string; name: string; name_en?: string }; preferenceCity?: { id: string; name: string; name_en?: string }; notifyByEmail?: boolean } = {}) => ({
    ...usersOf(1)[0],
    id: email,
    email,
    petitions: relations.petitionCity ? [{ city: relations.petitionCity }] : [],
    notificationPreferences: relations.preferenceCity
        ? [{ city: relations.preferenceCity, notifyByEmail: relations.notifyByEmail ?? true }]
        : [],
}) as unknown as PageUser;

// The city picker is a CityCombobox, so it opens a searchable listbox
// rather than a Select list. This follows the pattern in
// CityCombobox.test.tsx: click the combobox trigger, then click the
// city name inside the listbox.
async function pickCity(cityName: string) {
    fireEvent.click(screen.getByRole('combobox'));
    const list = await screen.findByRole('listbox');
    fireEvent.click(within(list).getByText(cityName));
}

async function pickKind(kindLabel: 'Either' | 'Petitions' | 'Signups') {
    await userEvent.click(screen.getByRole('button', { name: kindLabel }));
}

describe('UsersPage city filters', () => {
    beforeEach(() => {
        Element.prototype.scrollIntoView = jest.fn();
        Element.prototype.hasPointerCapture = jest.fn(() => false);
        Element.prototype.setPointerCapture = jest.fn();
        Element.prototype.releasePointerCapture = jest.fn();
        window.innerWidth = 1024;
    });

    it('filters the list by petition city', async () => {
        const athensPetitioner = cityUser('petitioner@example.com', { petitionCity: ATHENS });
        const athensSubscriber = cityUser('subscriber@example.com', { preferenceCity: ATHENS });
        const chaniaPetitioner = cityUser('other@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        users = [athensPetitioner, athensSubscriber, chaniaPetitioner, plain];
        render(<UsersPage />);

        await screen.findByText('plain@example.com');
        expect(screen.getByRole('button', { name: 'Either' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Petitions' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Signups' })).toBeDisabled();

        await pickCity('Athens');
        expect(screen.getByRole('button', { name: 'Petitions' })).toBeEnabled();
        await pickKind('Petitions');

        expect(await screen.findByText('petitioner@example.com')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Petitions' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByText('subscriber@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('other@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 1$/);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('filters by notification city and keeps a phone only subscriber', async () => {
        const phoneSubscriber = cityUser('phone@example.com', { preferenceCity: ATHENS, notifyByEmail: false });
        const emailSubscriber = cityUser('mail@example.com', { preferenceCity: ATHENS });
        const petitionOnly = cityUser('petition-only@example.com', { petitionCity: ATHENS });
        users = [phoneSubscriber, emailSubscriber, petitionOnly];
        render(<UsersPage />);

        await screen.findByText('petition-only@example.com');
        await pickCity('Athens');
        await pickKind('Signups');

        expect(screen.getByRole('button', { name: 'Signups' })).toHaveAttribute('aria-pressed', 'true');

        expect(await screen.findByText('phone@example.com')).toBeInTheDocument();
        expect(screen.getByText('mail@example.com')).toBeInTheDocument();
        expect(screen.queryByText('petition-only@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 2$/);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('shows both kinds for one city and narrows them by the search text', async () => {
        const petitionOnly = cityUser('petition-only@example.com', { petitionCity: ATHENS });
        const phoneSubscriber = cityUser('phone@example.com', { preferenceCity: ATHENS, notifyByEmail: false });
        const chaniaPetitioner = cityUser('chania-petitioner@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        // Outside the Athens filter, yet the search text below matches this
        // person too. A search that ignored the city filter would show them.
        const outsidePhone = cityUser('phone-outside@example.com');
        users = [petitionOnly, phoneSubscriber, chaniaPetitioner, plain, outsidePhone];
        render(<UsersPage />);

        await screen.findByText('plain@example.com');
        expect(screen.getByRole('button', { name: 'Either' })).toHaveAttribute('aria-pressed', 'true');
        await pickCity('Athens');

        expect(screen.queryByText('chania-petitioner@example.com')).not.toBeInTheDocument();

        expect(await screen.findByText('petition-only@example.com')).toBeInTheDocument();
        expect(screen.getByText('phone@example.com')).toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('phone-outside@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 2$/);

        await userEvent.type(screen.getByPlaceholderText('Search by name or email'), 'phone');

        expect(screen.getByText('phone@example.com')).toBeInTheDocument();
        expect(screen.queryByText('petition-only@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('phone-outside@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 1$/);
    });

    it('keeps the selected city and kind when a dialog refresh brings a new list', async () => {
        const athensPetitioner = cityUser('athens-petitioner@example.com', { petitionCity: ATHENS });
        const athensSubscriber = cityUser('athens-subscriber@example.com', { preferenceCity: ATHENS });
        const chaniaPetitioner = cityUser('chania-petitioner@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        users = [athensPetitioner, athensSubscriber, chaniaPetitioner, plain];
        render(<UsersPage />);

        await screen.findByText('plain@example.com');
        await pickCity('Athens');
        await pickKind('Petitions');
        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();
        expect(screen.queryByText('athens-subscriber@example.com')).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'athens-petitioner@example.com' }));
        const refreshedAthens = cityUser('athens-after-refresh@example.com', { petitionCity: ATHENS });
        users = [refreshedAthens, athensSubscriber, chaniaPetitioner, plain];
        await userEvent.click(screen.getByText('close dialog'));

        expect(await screen.findByText('athens-after-refresh@example.com')).toBeInTheDocument();
        expect(screen.queryByText('athens-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('athens-subscriber@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('chania-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 1$/);
    });

    it('filters the loaded list by city without a filtered request', async () => {
        const athensPetitioner = cityUser('athens-petitioner@example.com', { petitionCity: ATHENS });
        const chaniaPetitioner = cityUser('chania-petitioner@example.com', { petitionCity: CHANIA });
        const chaniaSubscriber = cityUser('chania-subscriber@example.com', { preferenceCity: CHANIA });
        const plain = cityUser('plain@example.com');
        const all = [athensPetitioner, chaniaPetitioner, chaniaSubscriber, plain];
        users = all;
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('petitionCityId=') || url.includes('notificationCityId=')) {
                return { ok: false, json: async () => ({}) };
            }
            return { ok: true, json: async () => all };
        }) as unknown as typeof fetch;

        render(<UsersPage />);
        await screen.findByText('plain@example.com');
        await pickCity('Athens');
        await pickKind('Petitions');

        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();
        expect(screen.queryByText('chania-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 1$/);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch).not.toHaveBeenCalledWith(expect.stringContaining('petitionCityId='));

        await pickCity('Chania');

        expect(await screen.findByText('chania-petitioner@example.com')).toBeInTheDocument();
        expect(screen.queryByText('chania-subscriber@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('athens-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 1$/);
        expect(global.fetch).toHaveBeenCalledTimes(1);

        await pickCity('All cities');

        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();
        expect(screen.getByText('chania-subscriber@example.com')).toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 4$/);
        expect(screen.getByRole('button', { name: 'Either' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Petitions' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Signups' })).toBeDisabled();
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('searches cities in the city picker by name and English name', async () => {
        const athens = { id: 'athens', name: 'Αθήνα', name_en: 'Athens' };
        const chania = { id: 'chania', name: 'Χανιά', name_en: 'Chania' };
        const athensUser = cityUser('athens@example.com', { petitionCity: athens });
        const chaniaUser = cityUser('chania@example.com', { preferenceCity: chania });
        users = [athensUser, chaniaUser];
        render(<UsersPage />);

        await screen.findByText('athens@example.com');
        expect(screen.getByRole('combobox')).toHaveTextContent('All cities');

        fireEvent.click(screen.getByRole('combobox'));
        expect(within(screen.getByRole('listbox')).getByText('All cities')).toBeInTheDocument();

        const search = await screen.findByPlaceholderText('Search cities...');
        fireEvent.change(search, { target: { value: 'athe' } });
        const list = screen.getByRole('listbox');

        expect(within(list).getByText('Αθήνα')).toBeInTheDocument();
        expect(within(list).queryByText('Χανιά')).not.toBeInTheDocument();

        fireEvent.click(within(list).getByText('Αθήνα'));
        expect(await screen.findByText('athens@example.com')).toBeInTheDocument();
        expect(screen.queryByText('chania@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('All users')).toHaveTextContent(/^All users 1$/);
    });
});
