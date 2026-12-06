import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserWithRelations } from '@/lib/db/users';
import { toast } from '@/hooks/use-toast';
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

function mockCityFetch(all: PageUser[], filtered: (url: string) => PageUser[] | undefined) {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        return { ok: true, json: async () => filtered(url) ?? all };
    }) as unknown as typeof fetch;
}

async function pickCity(label: string, cityName: string) {
    await userEvent.click(screen.getByRole('combobox', { name: label }));
    await userEvent.click(await screen.findByRole('option', { name: cityName }));
}

describe('UsersPage city filters', () => {
    beforeEach(() => {
        Element.prototype.scrollIntoView = jest.fn();
        Element.prototype.hasPointerCapture = jest.fn(() => false);
        Element.prototype.releasePointerCapture = jest.fn();
    });

    it('filters the list by petition city through the API', async () => {
        const athensPetitioner = cityUser('petitioner@example.com', { petitionCity: ATHENS });
        const chaniaPetitioner = cityUser('other@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        const all = [athensPetitioner, chaniaPetitioner, plain];
        users = all;
        mockCityFetch(all, (url) => url.includes('petitionCityId=athens') ? [athensPetitioner] : undefined);
        render(<UsersPage />);

        await screen.findByText('plain@example.com');
        await pickCity('Petition city', 'Athens');

        expect(await screen.findByText('petitioner@example.com')).toBeInTheDocument();
        expect(screen.queryByText('other@example.com')).not.toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('petitionCityId=athens'));
    });

    it('filters by notification city and keeps a phone only subscriber', async () => {
        const phoneSubscriber = cityUser('phone@example.com', { preferenceCity: ATHENS, notifyByEmail: false });
        const emailSubscriber = cityUser('mail@example.com', { preferenceCity: ATHENS });
        const petitionOnly = cityUser('petition-only@example.com', { petitionCity: ATHENS });
        const all = [phoneSubscriber, emailSubscriber, petitionOnly];
        users = all;
        mockCityFetch(all, (url) => url.includes('notificationCityId=athens') ? [phoneSubscriber, emailSubscriber] : undefined);
        render(<UsersPage />);

        await screen.findByText('petition-only@example.com');
        await pickCity('Notification city', 'Athens');

        expect(await screen.findByText('phone@example.com')).toBeInTheDocument();
        expect(screen.getByText('mail@example.com')).toBeInTheDocument();
        expect(screen.queryByText('petition-only@example.com')).not.toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('notificationCityId=athens'));
    });

    it('shows the union of both city filters and narrows it by the search text', async () => {
        const petitionOnly = cityUser('petition-only@example.com', { petitionCity: ATHENS });
        const phoneSubscriber = cityUser('phone@example.com', { preferenceCity: ATHENS, notifyByEmail: false });
        const plain = cityUser('plain@example.com');
        const both = [petitionOnly, phoneSubscriber];
        const all = [...both, plain];
        users = all;
        mockCityFetch(all, (url) => {
            const hasPetition = url.includes('petitionCityId=athens');
            const hasNotification = url.includes('notificationCityId=athens');
            if (hasPetition && hasNotification) return both;
            if (hasPetition) return [petitionOnly];
            if (hasNotification) return [phoneSubscriber];
            return undefined;
        });
        render(<UsersPage />);

        await screen.findByText('plain@example.com');
        await pickCity('Petition city', 'Athens');
        await pickCity('Notification city', 'Athens');

        expect(await screen.findByText('petition-only@example.com')).toBeInTheDocument();
        expect(screen.getByText('phone@example.com')).toBeInTheDocument();
        expect(screen.queryByText('plain@example.com')).not.toBeInTheDocument();

        await userEvent.type(screen.getByPlaceholderText('Search by name or email'), 'phone@');

        expect(screen.getByText('phone@example.com')).toBeInTheDocument();
        expect(screen.queryByText('petition-only@example.com')).not.toBeInTheDocument();
    });

    it('keeps the selected city when a dialog refresh resolves late', async () => {
        const athensPetitioner = cityUser('athens-petitioner@example.com', { petitionCity: ATHENS });
        const chaniaPetitioner = cityUser('chania-petitioner@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        const all = [athensPetitioner, chaniaPetitioner, plain];
        users = all;

        const deferredResponse = <T,>(rows: T[]) => ({ ok: true, json: async () => rows });
        let resolveUnfilteredRefresh!: () => void;
        let resolveAthensRefresh!: () => void;
        const unfilteredRefresh = new Promise<void>((resolve) => { resolveUnfilteredRefresh = resolve; });
        const athensRefresh = new Promise<void>((resolve) => { resolveAthensRefresh = resolve; });
        let unfilteredCalls = 0;
        let athensCalls = 0;
        let athensRefreshStarted = false;
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('petitionCityId=chania')) {
                return deferredResponse([chaniaPetitioner]);
            }
            if (url.includes('petitionCityId=athens')) {
                athensCalls += 1;
                if (athensCalls === 1) return deferredResponse([athensPetitioner]);
                athensRefreshStarted = true;
                await athensRefresh;
                return deferredResponse([athensPetitioner]);
            }
            unfilteredCalls += 1;
            if (unfilteredCalls === 1) return deferredResponse(all);
            await unfilteredRefresh;
            return deferredResponse(all);
        }) as unknown as typeof fetch;

        render(<UsersPage />);
        await screen.findByText('plain@example.com');
        await pickCity('Petition city', 'Athens');
        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'athens-petitioner@example.com' }));
        await userEvent.click(screen.getByText('close dialog'));

        await pickCity('Petition city', 'Chania');
        expect(await screen.findByText('chania-petitioner@example.com')).toBeInTheDocument();

        resolveUnfilteredRefresh();
        await waitFor(() => expect(athensRefreshStarted).toBe(true));
        resolveAthensRefresh();
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

        expect(screen.queryByText('athens-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('chania-petitioner@example.com')).toBeInTheDocument();
    });

    it('shows no stale rows when the city fetch fails', async () => {
        const athensPetitioner = cityUser('athens-petitioner@example.com', { petitionCity: ATHENS });
        const chaniaPetitioner = cityUser('chania-petitioner@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        const all = [athensPetitioner, chaniaPetitioner, plain];
        users = all;
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('petitionCityId=chania')) {
                return { ok: false, json: async () => ({}) };
            }
            if (url.includes('petitionCityId=athens')) {
                return { ok: true, json: async () => [athensPetitioner] };
            }
            return { ok: true, json: async () => all };
        }) as unknown as typeof fetch;

        render(<UsersPage />);
        await screen.findByText('plain@example.com');
        await pickCity('Petition city', 'Athens');
        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();

        await pickCity('Petition city', 'Chania');

        await waitFor(() => expect(toast).toHaveBeenCalled());
        expect(screen.queryByText('athens-petitioner@example.com')).not.toBeInTheDocument();
        expect(screen.getByText('No users match the city filters.')).toBeInTheDocument();
    });

    it('shows no previous city rows while the next city fetch is pending', async () => {
        const athensPetitioner = cityUser('athens-petitioner@example.com', { petitionCity: ATHENS });
        const chaniaPetitioner = cityUser('chania-petitioner@example.com', { petitionCity: CHANIA });
        const plain = cityUser('plain@example.com');
        const all = [athensPetitioner, chaniaPetitioner, plain];
        users = all;
        let resolveChania!: () => void;
        const chaniaFetch = new Promise<void>((resolve) => { resolveChania = resolve; });
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('petitionCityId=chania')) {
                await chaniaFetch;
                return { ok: true, json: async () => [chaniaPetitioner] };
            }
            if (url.includes('petitionCityId=athens')) {
                return { ok: true, json: async () => [athensPetitioner] };
            }
            return { ok: true, json: async () => all };
        }) as unknown as typeof fetch;

        render(<UsersPage />);
        await screen.findByText('plain@example.com');
        await pickCity('Petition city', 'Athens');
        expect(await screen.findByText('athens-petitioner@example.com')).toBeInTheDocument();

        await pickCity('Petition city', 'Chania');
        expect(screen.queryByText('athens-petitioner@example.com')).not.toBeInTheDocument();

        resolveChania();
        expect(await screen.findByText('chania-petitioner@example.com')).toBeInTheDocument();
    });
});
