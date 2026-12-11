import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserWithRelations } from '@/lib/db/users';
import UsersPage from '../page';

// The page's own job is the paging of the table: the rows, the dashboards and
// the dialogs are drawn by components that are not under test.
jest.mock('@/components/admin/users/analytics-dashboard', () => ({ AnalyticsDashboard: () => null }));
jest.mock('@/components/admin/users/user-stats', () => ({ UserStats: () => null }));
jest.mock('@/components/admin/users/seed-users-dialog', () => ({ SeedUsersDialog: () => null }));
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
const cityUser = (email: string, relations: { petitionCity?: typeof ATHENS; preferenceCity?: typeof ATHENS; notifyByEmail?: boolean } = {}) => ({
    ...usersOf(1)[0],
    id: email,
    email,
    petitions: relations.petitionCity ? [{ city: relations.petitionCity }] : [],
    notificationPreferences: relations.preferenceCity
        ? [{ city: relations.preferenceCity, notifyByEmail: relations.notifyByEmail ?? true }]
        : [],
}) as unknown as PageUser;

async function pickCity(cityName: string) {
    await userEvent.click(screen.getByRole('combobox', { name: 'City' }));
    await userEvent.click(await screen.findByRole('option', { name: cityName }));
}

async function pickKind(kindLabel: 'Either' | 'Petitions' | 'Signups') {
    await userEvent.click(screen.getByRole('button', { name: kindLabel }));
}

describe('UsersPage city filters', () => {
    beforeEach(() => {
        Element.prototype.scrollIntoView = jest.fn();
        Element.prototype.hasPointerCapture = jest.fn(() => false);
        Element.prototype.releasePointerCapture = jest.fn();
    });

    it('filters the list by petition city', async () => {
        const athensPetitioner = cityUser('petitioner@example.com', { petitionCity: ATHENS });
        const athensSubscriber = cityUser('subscriber@example.com', { preferenceCity: ATHENS });
        const chaniaPetitioner = cityUser('other@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        users = [athensPetitioner, athensSubscriber, chaniaPetitioner, plain];
        render(<UsersPage />);

        await screen.findByText('plain@example.com');
        await pickCity('Athens');
        await pickKind('Petitions');

        expect(await screen.findByText('petitioner@example.com')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Petitions' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByText('subscriber@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('other@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('Users (1)')).toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('filters by notification city and keeps a phone only subscriber', async () => {
        const phoneSubscriber = cityUser('phone@example.com', { preferenceCity: ATHENS, notifyByEmail: false });
        const emailSubscriber = cityUser('mail@example.com', { preferenceCity: ATHENS });
        const petitionOnly = cityUser('petition-only@example.com', { petitionCity: ATHENS });
        users = [phoneSubscriber, emailSubscriber, petitionOnly];
        render(<UsersPage />);

        await screen.findByText('petition-only@example.com');
        await pickKind('Signups');
        await pickCity('Athens');

        expect(screen.getByRole('button', { name: 'Signups' })).toHaveAttribute('aria-pressed', 'true');

        expect(await screen.findByText('phone@example.com')).toBeInTheDocument();
        expect(screen.getByText('mail@example.com')).toBeInTheDocument();
        expect(screen.queryByText('petition-only@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('Users (2)')).toBeInTheDocument();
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
        expect(screen.getByText('Users (2)')).toBeInTheDocument();

        await userEvent.type(screen.getByPlaceholderText('Search by name or email'), 'phone');

        expect(screen.getByText('phone@example.com')).toBeInTheDocument();
        expect(screen.queryByText('petition-only@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('phone-outside@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('Users (1)')).toBeInTheDocument();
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
        expect(screen.getByText('Users (1)')).toBeInTheDocument();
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
        expect(screen.getByText('Users (1)')).toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch).not.toHaveBeenCalledWith(expect.stringContaining('petitionCityId='));

        await pickCity('Chania');

        expect(await screen.findByText('chania-petitioner@example.com')).toBeInTheDocument();
        expect(screen.queryByText('chania-subscriber@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('athens-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('Users (1)')).toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledTimes(1);

        await pickCity('All cities');

        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();
        expect(screen.getByText('chania-subscriber@example.com')).toBeInTheDocument();
        expect(screen.getByText('Users (4)')).toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });
});
