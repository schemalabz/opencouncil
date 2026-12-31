import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { GrantRow, GrantScopes } from '@/lib/db/grants';
import { TeamTable } from '../TeamTable';

// The text of a message is its key, and its count when it has one.
jest.mock('next-intl', () => ({
    useTranslations: () => (key: string, values?: { count?: number }) => (values?.count === undefined ? key : `${key} ${values.count}`),
    useLocale: () => 'en',
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }), useSearchParams: () => new URLSearchParams() }));
jest.mock('@/i18n/routing', () => ({ Link: 'a', usePathname: () => '/' }));
const toast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ toast: (args: unknown) => toast(args) }));

const base = {
    realm: null, cityId: null, partyId: null, personId: null, administrativeBodyId: null,
    claimedAt: null, acceptedAt: new Date('2026-10-01'), revokedAt: null, createdAt: new Date('2026-10-01'),
    grantedBy: { id: 'u0', name: 'Mayor', email: 'mayor@example.com' }, revokedBy: null,
    city: null, administrativeBody: null, party: null, person: null,
};
const cityGrant: GrantRow = {
    ...base, id: 'g1', role: 'admin', cityId: 'athens', city: { id: 'athens', name: 'Athens' },
    user: { id: 'u1', email: 'anna@example.com', name: 'Anna', isMachine: false }, status: 'active',
};
const bodyInvite: GrantRow = {
    ...base, id: 'g2', role: 'records', administrativeBodyId: 'b1', acceptedAt: null,
    administrativeBody: { id: 'b1', name: 'Council', cityId: 'athens', city: { name: 'Athens' } },
    user: { id: 'u2', email: 'nobody@example.com', name: null, isMachine: false }, status: 'pending',
};
const expiredInvite: GrantRow = {
    ...base, id: 'g5', role: 'viewer', cityId: 'athens', city: { id: 'athens', name: 'Athens' }, acceptedAt: null,
    user: { id: 'u5', email: 'late@example.com', name: 'Late', isMachine: false }, status: 'expired',
};
const revokedGrant: GrantRow = {
    ...base, id: 'g3', role: 'viewer', cityId: 'athens', city: { id: 'athens', name: 'Athens' },
    revokedAt: new Date('2026-10-02'), revokedBy: { id: 'u0', name: 'Mayor' },
    user: { id: 'u3', email: 'gone@example.com', name: 'Gone', isMachine: false }, status: 'revoked',
};
const scopes: GrantScopes = {
    realms: ['greece'],
    cities: [{ id: 'athens', name: 'Athens', realm: 'greece' }],
    bodies: [{ id: 'b1', name: 'Council', cityId: 'athens' }],
    parties: [],
};
const athens = { id: 'athens', name: 'Athens', authorityType: 'municipality' as const };

/** The row of a person: the outer list item, not the one of a role. */
const rowOf = (text: string) => screen.getByText(text).closest<HTMLElement>('ul.divide-y > li')!;
const openTab = (name: 'members' | 'invitations' | 'history') => userEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
const requestOf = (method: string) => fetchMock.mock.calls.find(([, init]) => init?.method === method);

let fetchMock: jest.Mock;
beforeEach(() => {
    toast.mockClear();
    fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => [] }));
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('TeamTable', () => {
    it('shows the members first, and the invitations and the history on their own tabs', async () => {
        render(<TeamTable grants={[cityGrant, bodyInvite, expiredInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);

        expect(screen.getByRole('heading', { level: 1, name: 'title' })).toBeInTheDocument();
        const member = rowOf('Anna');
        expect(within(member).getByText('anna@example.com')).toBeInTheDocument();
        expect(within(member).getByText(/· Athens$/)).toBeInTheDocument();
        expect(within(member).getByText('role.admin')).toHaveAttribute('title', 'roleHint.admin');
        expect(within(member).getByRole('button', { name: /^revoke\.action/ })).toBeInTheDocument();
        expect(screen.queryByText('nobody@example.com')).not.toBeInTheDocument();

        await openTab('invitations');
        const invite = rowOf('nobody@example.com');
        expect(within(invite).getByText(/· Council, Athens$/)).toBeInTheDocument();
        expect(within(invite).getByText('expires')).toBeInTheDocument();
        expect(within(invite).getByRole('button', { name: /^resend\.action/ })).toBeInTheDocument();
        expect(within(invite).getByRole('button', { name: /^withdraw\.action/ })).toBeInTheDocument();
        expect(within(rowOf('Late')).getByText(/^status\.expired · /)).toBeInTheDocument();
        expect(screen.queryByText('Anna')).not.toBeInTheDocument();
    });

    it('lists a person once, with every role', () => {
        render(<TeamTable grants={[cityGrant, { ...cityGrant, id: 'g7', role: 'records' }]} scopes={scopes} superadmin={false} viewerId="viewer" />);

        const row = rowOf('Anna');
        expect(within(row).getByText('role.admin')).toBeInTheDocument();
        expect(within(row).getByText('role.records')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^members/ })).toHaveTextContent('members 1');
    });

    it.each([
        ['admin', 'partyRoleHint.admin'],
        ['viewer', 'roleHint.viewer'],
    ] as const)('describes the %s role on a party', (role, hint) => {
        const partyGrant: GrantRow = {
            ...base, id: 'g9', role, partyId: 'p1', party: { id: 'p1', name: 'Greens', cityId: 'athens', city: { name: 'Athens' } },
            user: { id: 'u9', email: 'party@example.com', name: 'Party Admin', isMachine: false }, status: 'active',
        };
        render(<TeamTable grants={[partyGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        expect(screen.getByText(`role.${role}`)).toHaveAttribute('title', hint);
    });

    it('folds a long list of roles until a click', async () => {
        const many = Array.from({ length: 7 }, (_, i): GrantRow => ({ ...cityGrant, id: `m${i}`, cityId: `c${i}`, city: { id: `c${i}`, name: `City ${i}` } }));
        render(<TeamTable grants={many} scopes={scopes} superadmin={false} viewerId="viewer" />);

        expect(screen.getAllByText('role.admin')).toHaveLength(4);
        await userEvent.click(screen.getByRole('button', { name: 'moreRoles 3' }));
        expect(screen.getAllByText('role.admin')).toHaveLength(7);
        const fewer = screen.getByRole('button', { name: 'fewerRoles' });
        expect(fewer).toHaveFocus();
        await userEvent.click(fewer);
        expect(screen.getAllByText('role.admin')).toHaveLength(4);
    });

    it.each([[5, 5], [6, 4]])('shows, of %i roles, %i before a click', (held, shown) => {
        const many = Array.from({ length: held }, (_, i): GrantRow => ({ ...cityGrant, id: `m${i}` }));
        render(<TeamTable grants={many} scopes={scopes} superadmin={false} viewerId="viewer" />);
        expect(screen.getAllByText('role.admin')).toHaveLength(shown);
        expect(screen.queryAllByRole('button', { name: /^moreRoles/ })).toHaveLength(held > shown ? 1 : 0);
    });

    it('marks the open tab', async () => {
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('invitations');
        expect(screen.getByRole('button', { name: /^invitations/ })).toHaveAttribute('aria-current', 'true');
        expect(screen.getByRole('button', { name: /^members/ })).not.toHaveAttribute('aria-current');
    });

    it('loads the history when its tab opens, with no action on its rows', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [cityGrant, revokedGrant] });
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        expect(fetchMock).not.toHaveBeenCalled();

        await openTab('history');

        expect(fetchMock).toHaveBeenCalledWith('/api/admin/grants?includeRevoked=1');
        await screen.findByText('Gone');
        expect(within(rowOf('Gone')).getByText(/status\.revoked/)).toBeInTheDocument();
        expect(within(rowOf('Gone')).queryByRole('button')).not.toBeInTheDocument();
    });

    it('lists first the person whose role ended last in the history', async () => {
        const later: GrantRow = { ...revokedGrant, id: 'g9', revokedAt: new Date('2026-12-01'), user: { ...revokedGrant.user, id: 'u9', name: 'Zed' } };
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [revokedGrant, later] });
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');
        await screen.findByText('Zed');
        expect(screen.getAllByText(/^(Zed|Gone)$/).map((node) => node.textContent)).toEqual(['Zed', 'Gone']);
    });

    it('shows the role that ended last above the fold of the history', async () => {
        // The API lists the newest row first. The oldest one ended last.
        const ended = Array.from({ length: 6 }, (_, i): GrantRow => ({
            ...revokedGrant, id: `h${i}`, cityId: `c${i}`, city: { id: `c${i}`, name: `City ${i}` },
            createdAt: new Date(2026, 9, 20 - i), revokedAt: new Date(2026, 10, i === 5 ? 30 : 10 - i),
        }));
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(ended)) });
        render(<TeamTable grants={[]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');

        expect(await screen.findByRole('button', { name: 'moreRoles 2' })).toBeInTheDocument();
        expect(within(rowOf('Gone')).getAllByText(/· City \d$/).map((scope) => scope.textContent?.trim()))
            .toEqual(['· City 5', '· City 0', '· City 1', '· City 2']);
    });

    it('names a withdrawn invite in the history', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [{ ...revokedGrant, acceptedAt: null }] });
        render(<TeamTable grants={[]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');
        expect(await screen.findByText(/inviteWithdrawn/)).toBeInTheDocument();
    });

    it('says when the history is empty', async () => {
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');
        expect(await screen.findByText('historyEmpty')).toBeInTheDocument();
    });

    it('says when the history did not load, and asks again on a second click', async () => {
        fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');
        expect(await screen.findByText('errorGeneric')).toBeInTheDocument();

        await openTab('history');
        expect(await screen.findByText('historyEmpty')).toBeInTheDocument();
    });

    // A body that is cut answers 200, and its read rejects.
    const unreadable = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } };
    const answer = (rows: GrantRow[]) => ({ ok: true, status: 200, json: async () => rows });
    const roleChoices = async () => {
        await userEvent.click(screen.getByRole('button', { name: 'dialog.role' }));
        return (await screen.findAllByRole('menuitemradio')).map((item) => item.textContent?.trim());
    };
    const ROLE_NAMES = ['filters.allRoles', 'role.admin', 'role.records', 'role.meetings', 'role.highlights', 'role.viewer'];

    it('shows the error and no spinner when the history cannot be read', async () => {
        fetchMock.mockResolvedValue(unreadable);
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');

        expect(await screen.findByText('errorGeneric')).toBeInTheDocument();
        expect(screen.queryByText('loading')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('loading')).not.toBeInTheDocument();
        expect(toast).toHaveBeenCalledWith({ title: 'errorGeneric', variant: 'destructive' });
    });

    it('asks again on a click of the button under the error', async () => {
        fetchMock.mockResolvedValueOnce(unreadable).mockResolvedValueOnce(answer([cityGrant, revokedGrant]));
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');

        await userEvent.click(await screen.findByRole('button', { name: 'retry' }));
        expect(await screen.findByText('Gone')).toBeInTheDocument();
        expect(screen.queryByText('errorGeneric')).not.toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        // The button went with the error, and the focus did not.
        expect(screen.getByRole('button', { name: /^history/ })).toHaveFocus();
    });

    it.each([
        ['waits', () => new Promise(() => {})],
        ['failed', async () => ({ ok: false, status: 500, json: async () => ({}) })],
    ])('counts nobody in the menus and on the tab while the history %s', async (_when, request) => {
        fetchMock.mockImplementation(request);
        render(<TeamTable grants={[cityGrant, bodyInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');

        expect(await roleChoices()).toEqual(ROLE_NAMES);
        await userEvent.keyboard('{Escape}');
        expect(screen.getByRole('button', { name: 'history' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('combobox', { name: 'dialog.city' }));
        expect((await screen.findAllByRole('option')).map((item) => item.textContent?.trim())).toEqual(['filters.allCities', 'Athens']);
    });

    it('counts the history in the menus and on the tab once it is there', async () => {
        fetchMock.mockResolvedValue(answer([cityGrant, bodyInvite, revokedGrant]));
        render(<TeamTable grants={[cityGrant, bodyInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');
        await screen.findByText('Gone');

        expect(screen.getByRole('button', { name: /^history/ })).toHaveTextContent('history 1');
        expect(await roleChoices()).toEqual(['filters.allRoles 1', 'role.admin 0', 'role.records 0', 'role.meetings 0', 'role.highlights 0', 'role.viewer 1']);
    });

    it('says that the history loads, and asks for it once', async () => {
        fetchMock.mockImplementation(() => new Promise(() => {}));
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('history');
        expect(screen.getByRole('status')).toHaveTextContent('loading');

        await openTab('members');
        await openTab('history');
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    describe('after an action', () => {
        const revokeAnna = async () => {
            await openTab('members');
            await userEvent.click(screen.getByRole('button', { name: /^revoke\.action/ }));
            await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));
        };
        const afterRevoke = (list: unknown) => (_url: string, init?: RequestInit) =>
            Promise.resolve(init?.method === 'DELETE' ? { ok: true, status: 204 } : list);

        it('keeps a loaded history, and says when the new list cannot be read', async () => {
            fetchMock.mockResolvedValue(answer([cityGrant, revokedGrant]));
            render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
            await openTab('history');
            await screen.findByText('Gone');

            fetchMock.mockImplementation(afterRevoke(unreadable));
            await revokeAnna();
            await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'errorGeneric', variant: 'destructive' }));
            const asked = fetchMock.mock.calls.length;
            await openTab('history');
            expect(screen.getByText('Gone')).toBeInTheDocument();
            expect(fetchMock).toHaveBeenCalledTimes(asked);
        });

        it('does not count the history as loaded after a revoke that ran before it was asked for', async () => {
            fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
                init?.method === 'DELETE' ? { ok: true, status: 204 } : answer(url.includes('includeRevoked') ? [revokedGrant] : []));
            render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
            await revokeAnna();
            await screen.findByText('empty');
            expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/grants');

            await openTab('history');
            expect(await screen.findByText('Gone')).toBeInTheDocument();
        });
    });

    describe('while the history loads', () => {
        const ended: GrantRow = { ...cityGrant, status: 'revoked', revokedAt: new Date('2026-12-01'), revokedBy: { id: 'u0', name: 'Mayor' } };

        it('keeps a revoke made meanwhile, whichever answer comes last', async () => {
            let answerHistory: (value: unknown) => void = () => {};
            const lists: string[] = [];
            fetchMock.mockImplementation((url: string, init?: RequestInit) => {
                if (init?.method === 'DELETE') return Promise.resolve({ ok: true, status: 204 });
                lists.push(url);
                return lists.length === 1 ? new Promise((resolve) => { answerHistory = resolve; }) : Promise.resolve(answer([revokedGrant, ended]));
            });
            render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
            await openTab('history');
            await openTab('members');
            await userEvent.click(screen.getByRole('button', { name: /^revoke\.action/ }));
            await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));
            await waitFor(() => expect(lists).toEqual(['/api/admin/grants?includeRevoked=1', '/api/admin/grants?includeRevoked=1']));

            // The first request read the list before the revoke.
            await act(async () => answerHistory(answer([cityGrant, revokedGrant])));
            expect(screen.getByText('empty')).toBeInTheDocument();
            await openTab('history');
            expect(screen.getByText('Anna')).toBeInTheDocument();
            expect(screen.getByText('Gone')).toBeInTheDocument();
        });

        it.each([
            ['that fails late', async (late: Promise<void>) => { await late; return { ok: false, status: 500, json: async () => ({}) }; }],
            ['with a late body', async (late: Promise<void>) => ({ ok: true, status: 200, json: async () => { await late; return [cityGrant, revokedGrant]; } })],
        ])('ignores an older answer %s', async (_name, older) => {
            let release: () => void = () => {};
            const late = new Promise<void>((resolve) => { release = resolve; });
            let lists = 0;
            fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
                if (init?.method === 'DELETE') return { ok: true, status: 204 };
                return ++lists > 1 ? answer([revokedGrant, ended]) : older(late);
            });
            render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
            await openTab('history');
            await openTab('members');
            await userEvent.click(screen.getByRole('button', { name: /^revoke\.action/ }));
            await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));
            expect(await screen.findByText('empty')).toBeInTheDocument();

            await act(async () => release());
            expect(screen.getByText('empty')).toBeInTheDocument();
            expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'errorGeneric' }));
        });
    });

    it('revokes a role after a confirmation that names the row', async () => {
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);

        await userEvent.click(screen.getByRole('button', { name: /^revoke\.action/ }));
        expect(await screen.findByText('Anna · role.admin · Athens')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'revoke.title' }));

        await waitFor(() => expect(requestOf('DELETE')).toBeDefined());
        expect(JSON.parse(requestOf('DELETE')?.[1].body)).toEqual({ grantId: 'g1' });
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/grants'));
        expect(toast).toHaveBeenCalledWith({ title: 'revoke.done' });
    });

    it('withdraws an invite with its own confirmation', async () => {
        render(<TeamTable grants={[bodyInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('invitations');

        await userEvent.click(screen.getByRole('button', { name: /^withdraw\.action/ }));
        await userEvent.click(await screen.findByRole('button', { name: 'withdraw.title' }));

        await waitFor(() => expect(requestOf('DELETE')).toBeDefined());
        expect(JSON.parse(requestOf('DELETE')?.[1].body)).toEqual({ grantId: 'g2' });
        await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'withdraw.done' }));
    });

    it('resends an invite with the same role on the same scope', async () => {
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            init?.method === 'POST'
                ? { ok: true, status: 201, json: async () => ({ ...bodyInvite, inviteEmailSent: true }) }
                : { ok: true, status: 200, json: async () => [bodyInvite] });
        render(<TeamTable grants={[bodyInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('invitations');

        await userEvent.click(screen.getByRole('button', { name: /^resend\.action/ }));

        await waitFor(() => expect(requestOf('POST')).toBeDefined());
        expect(JSON.parse(requestOf('POST')?.[1].body)).toEqual({
            email: 'nobody@example.com', name: null, role: 'records', scope: { administrativeBodyId: 'b1' },
        });
        await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'resend.done' }));
    });

    it('warns when the resent invite email did not go out', async () => {
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            init?.method === 'POST'
                ? { ok: true, status: 201, json: async () => ({ ...bodyInvite, inviteEmailSent: false }) }
                : { ok: true, status: 200, json: async () => [bodyInvite] });
        render(<TeamTable grants={[bodyInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await openTab('invitations');

        await userEvent.click(screen.getByRole('button', { name: /^resend\.action/ }));

        await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'dialog.emailFailed', variant: 'destructive' }));
    });

    it('explains a refused revoke with the copy of its code', async () => {
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            init?.method === 'DELETE'
                ? { ok: false, status: 400, json: async () => ({ error: 'last-admin' }) }
                : { ok: true, status: 200, json: async () => [] });
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);

        await userEvent.click(screen.getByRole('button', { name: /^revoke\.action/ }));
        await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));

        await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'revoke.failed', description: 'errors.last-admin' })));
    });

    it('offers no action on a claimed row, or on a realm or a person grant of a realm admin', () => {
        const claimed: GrantRow = { ...cityGrant, id: 'g4', claimedAt: new Date('2026-10-03'), user: { ...cityGrant.user, id: 'u4', name: 'Claimed' } };
        const realmGrant: GrantRow = { ...cityGrant, id: 'g6', cityId: null, city: null, realm: 'greece', user: { ...cityGrant.user, id: 'u6', name: 'Peer' } };
        const { rerender } = render(<TeamTable grants={[cityGrant, claimed, realmGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);

        expect(within(rowOf('Anna')).getByRole('button', { name: /^revoke\.action/ })).toBeInTheDocument();
        expect(within(rowOf('Claimed')).queryByRole('button')).not.toBeInTheDocument();
        expect(within(rowOf('Peer')).queryByRole('button')).not.toBeInTheDocument();

        rerender(<TeamTable grants={[cityGrant, claimed, realmGrant]} scopes={scopes} superadmin viewerId="viewer" />);
        expect(within(rowOf('Peer')).getByRole('button', { name: /^revoke\.action/ })).toBeInTheDocument();
        expect(within(rowOf('Claimed')).queryByRole('button')).not.toBeInTheDocument();
    });

    it("offers no revoke on the viewer's own row", async () => {
        render(<TeamTable grants={[cityGrant, bodyInvite]} scopes={scopes} superadmin viewerId="u1" />);
        expect(within(rowOf('Anna')).queryByRole('button', { name: /^revoke\.action/ })).not.toBeInTheDocument();
        await openTab('invitations');
        expect(within(rowOf('nobody@example.com')).getByRole('button', { name: /^withdraw\.action/ })).toBeInTheDocument();
    });

    it('shows the error toast when the request does not reach the server', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);

        await userEvent.click(screen.getByRole('button', { name: /^revoke\.action/ }));
        await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));

        await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'errorGeneric' })));
    });

    it('shows an empty state when nobody holds a role and no invite is open', () => {
        render(<TeamTable grants={[revokedGrant]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        expect(screen.getByText('empty')).toBeInTheDocument();
        expect(screen.getByText('emptyHint')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'viewInvitations' })).not.toBeInTheDocument();
    });

    it('names the invited people when nobody holds a role, and opens their tab', async () => {
        const second: GrantRow = { ...bodyInvite, id: 'g9', role: 'viewer' };
        render(<TeamTable grants={[bodyInvite, second, expiredInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        expect(screen.getByRole('button', { name: /^members/ })).toHaveAttribute('aria-current', 'true');
        expect(screen.getByText('empty')).toBeInTheDocument();
        // Two people hold the three invites, as the tab says.
        expect(screen.getByText('peopleInvited 2')).toBeInTheDocument();
        const tab = screen.getByRole('button', { name: /^invitations/ });
        expect(tab).toHaveTextContent('invitations 2');
        expect(screen.queryByText('emptyHint')).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'viewInvitations' }));
        expect(screen.getByText('nobody@example.com')).toBeInTheDocument();
        expect(screen.getByText('Late')).toBeInTheDocument();
        expect(screen.queryByText('empty')).not.toBeInTheDocument();
        expect(tab).toHaveAttribute('aria-current', 'true');
        expect(tab).toHaveFocus();
        expect(screen.getByRole('button', { name: /^members/ })).not.toHaveAttribute('aria-current');
        expect(await roleChoices()).toEqual(['filters.allRoles 2', 'role.admin 0', 'role.records 1', 'role.meetings 0', 'role.highlights 0', 'role.viewer 2']);
    });

    it('says that nobody matches, and names no invited people, while a filter stands', async () => {
        render(<TeamTable grants={[bodyInvite]} scopes={scopes} superadmin={false} viewerId="viewer" />);
        await userEvent.type(screen.getByRole('searchbox'), 'nobody');
        expect(screen.getByText('filters.noMatch')).toBeInTheDocument();
        expect(screen.queryByText(/^peopleInvited/)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^invitations/ })).toHaveTextContent('invitations 1');
    });

    // The Team tab of a city: the page owns the h1, every scope sits in the
    // city, and the list asks the API for that city only.
    it('fits under the city page as a tab', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [cityGrant, bodyInvite] });
        render(<TeamTable grants={[cityGrant, bodyInvite]} scopes={scopes} superadmin={false} city={athens} viewerId="viewer" />);

        expect(screen.getByRole('heading', { level: 2, name: 'title' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
        expect(within(rowOf('Anna')).getByText(/· wholeCity\.municipality$/)).toBeInTheDocument();
        await openTab('invitations');
        expect(within(rowOf('nobody@example.com')).getByText(/· Council$/)).toBeInTheDocument();

        await openTab('history');
        expect(fetchMock).toHaveBeenCalledWith('/api/admin/grants?cityId=athens&includeRevoked=1');
    });

    describe('filters', () => {
        const paris: GrantRow = {
            ...base, id: 'g8', role: 'viewer', cityId: 'paris', city: { id: 'paris', name: 'Paris' },
            user: { id: 'u8', email: 'zoe@example.com', name: 'Zoé', isMachine: false }, status: 'active',
        };
        const renderAll = (city?: typeof athens) =>
            render(<TeamTable grants={[cityGrant, paris, bodyInvite]} scopes={scopes} superadmin={false} city={city} viewerId="viewer" />);
        const pickRole = async (name: RegExp) => {
            await userEvent.click(screen.getByRole('button', { name: 'dialog.role' }));
            await userEvent.click(await screen.findByRole('menuitemradio', { name }));
        };

        it('keeps a role from tab to tab, and counts what each tab shows', async () => {
            renderAll();
            await pickRole(/^role\.records/);

            expect(screen.getByText('filters.noMatch')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /^members/ })).toHaveTextContent('members 0');
            await openTab('invitations');
            expect(screen.getByText('nobody@example.com')).toBeInTheDocument();
        });

        it('searches without accents, and clears every filter at once', async () => {
            renderAll();
            await userEvent.type(screen.getByRole('searchbox'), 'zoe');
            expect(screen.getByText('Zoé')).toBeInTheDocument();
            expect(screen.queryByText('Anna')).not.toBeInTheDocument();

            await pickRole(/^role\.admin/);
            await userEvent.click(screen.getByRole('button', { name: 'filters.clear' }));
            expect(screen.getByText('Anna')).toBeInTheDocument();
            expect(screen.getByText('Zoé')).toBeInTheDocument();
            expect(screen.getByRole('searchbox')).toHaveFocus();
        });

        const renderCityTab = () => render(<TeamTable grants={[cityGrant, bodyInvite]} scopes={scopes} superadmin={false} city={athens} viewerId="viewer" />);

        it('finds nobody by the name of the city on its own tab, which shows no such name', async () => {
            renderCityTab();
            await userEvent.type(screen.getByRole('searchbox'), 'Athens');
            expect(screen.getByText('filters.noMatch')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /^members/ })).toHaveTextContent('members 0');
            expect(screen.getByRole('button', { name: /^invitations/ })).toHaveTextContent('invitations 0');
        });

        it('finds a role on the whole city by the text of its row, and counts the same people', async () => {
            renderCityTab();
            await userEvent.type(screen.getByRole('searchbox'), 'WHOLECITY');
            expect(screen.getByText('Anna')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /^members/ })).toHaveTextContent('members 1');
            expect(screen.getByRole('button', { name: /^invitations/ })).toHaveTextContent('invitations 0');
            expect(await roleChoices()).toEqual(['filters.allRoles 1', 'role.admin 1', 'role.records 0', 'role.meetings 0', 'role.highlights 0', 'role.viewer 0']);
        });

        it('searches the scope with its city on the admin page', async () => {
            renderAll();
            await openTab('invitations');
            await userEvent.type(screen.getByRole('searchbox'), 'council, athens');
            expect(screen.getByText('nobody@example.com')).toBeInTheDocument();
        });

        it('names the city of the filter, also after its last row is gone', async () => {
            fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
                init?.method === 'DELETE' ? { ok: true, status: 204 } : { ok: true, status: 200, json: async () => [cityGrant] });
            renderAll();
            await userEvent.click(screen.getByRole('combobox', { name: 'dialog.city' }));
            await userEvent.click(await screen.findByRole('option', { name: /^Paris/ }));
            expect(screen.queryByText('Anna')).not.toBeInTheDocument();

            await userEvent.click(within(rowOf('Zoé')).getByRole('button', { name: /^revoke\.action/ }));
            await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));
            expect(await screen.findByText('filters.noMatch')).toBeInTheDocument();
            expect(screen.getByRole('combobox', { name: 'dialog.city: Paris' })).toBeInTheDocument();
        });

        const pickCity = async (name: RegExp) => {
            await userEvent.click(screen.getByRole('combobox'));
            await userEvent.click(await screen.findByRole('option', { name }));
        };

        it('keeps the city when it is chosen again, and drops it with the first choice', async () => {
            renderAll();
            await pickCity(/^Paris/);
            await pickCity(/^Paris/);
            expect(screen.getByRole('combobox', { name: 'dialog.city: Paris' })).toBeInTheDocument();
            expect(screen.queryByText('Anna')).not.toBeInTheDocument();

            await pickCity(/^filters\.allCities/);
            expect(screen.getByRole('combobox', { name: 'dialog.city' })).toHaveTextContent('dialog.city');
            expect(screen.getByText('Anna')).toBeInTheDocument();
        });

        it('clears the city with the other filters', async () => {
            renderAll();
            await pickCity(/^Paris/);
            await userEvent.type(screen.getByRole('searchbox'), 'anna');
            await userEvent.click(screen.getByRole('button', { name: 'filters.clear' }));
            expect(screen.getByText('Anna')).toBeInTheDocument();
            expect(screen.getByRole('combobox', { name: 'dialog.city' })).toBeInTheDocument();
        });

        it('counts the open tab in the menus, and keeps a city of another tab', async () => {
            renderAll();
            await userEvent.click(screen.getByRole('button', { name: 'dialog.role' }));
            expect(await screen.findByRole('menuitemradio', { name: 'role.records 0' })).toBeInTheDocument();
            await userEvent.keyboard('{Escape}');
            await openTab('invitations');
            await userEvent.click(screen.getByRole('combobox'));
            expect(await screen.findByRole('option', { name: 'Paris 0' })).toBeInTheDocument();
        });

        it('keeps the role when a city is chosen', async () => {
            renderAll();
            await pickRole(/^role\.admin/);
            await pickCity(/^Paris/);
            expect(screen.getByText('filters.noMatch')).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: 'dialog.role: role.admin' }));
            expect(await screen.findByRole('menuitemradio', { name: /^role\.admin/ })).toBeChecked();
        });

        it('marks the first choice of the city menu while no city is chosen, and counts the people of each city', async () => {
            renderAll();
            const button = screen.getByRole('combobox', { name: 'dialog.city' });
            expect(button).not.toHaveClass('border-foreground');
            await userEvent.click(button);

            const choices = await screen.findAllByRole('option');
            expect(choices.map((item) => item.textContent?.trim())).toEqual(['filters.allCities 2', 'Athens 1', 'Paris 1']);
            expect(choices.map((item) => item.classList.contains('text-orange-700'))).toEqual([true, false, false]);
        });

        it.each([
            ['a choice', '{Enter}{ArrowDown}{Enter}', 'dialog.role: role.admin'],
            ['Escape', '{Enter}{Escape}', 'dialog.role'],
        ])('returns the focus to the role button after %s', async (_after, keys, name) => {
            renderAll();
            const button = screen.getByRole('button', { name: 'dialog.role' });
            button.focus();
            await userEvent.keyboard(keys);

            expect(screen.queryByRole('menu')).not.toBeInTheDocument();
            expect(button).toHaveAccessibleName(name);
            await waitFor(() => expect(button).toHaveFocus());
        });

        it('keeps the search after the list gets short', async () => {
            fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
                init?.method === 'DELETE' ? { ok: true, status: 204 } : { ok: true, status: 200, json: async () => [cityGrant] });
            render(<TeamTable grants={[cityGrant, paris]} scopes={scopes} superadmin={false} viewerId="viewer" />);
            await userEvent.type(screen.getByRole('searchbox'), 'zoe');
            await userEvent.click(within(rowOf('Zoé')).getByRole('button', { name: /^revoke\.action/ }));
            await userEvent.click(await screen.findByRole('button', { name: 'revoke.title' }));
            await screen.findByText('filters.noMatch');

            await userEvent.clear(screen.getByRole('searchbox'));
            expect(screen.getByRole('searchbox')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'dialog.role' })).toBeInTheDocument();
        });

        it('shows the filters for a team of nobody', () => {
            render(<TeamTable grants={[]} scopes={scopes} superadmin={false} city={athens} viewerId="viewer" />);
            expect(screen.getByRole('searchbox')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'dialog.role' })).toBeInTheDocument();
        });

        it('offers a city filter on the admin page only', () => {
            const { unmount } = renderAll();
            expect(screen.getByRole('combobox')).toHaveTextContent('dialog.city');
            unmount();
            renderAll(athens);
            expect(screen.getByRole('searchbox')).toBeInTheDocument();
            expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
        });
    });
});

describe('the superadmins of the admin page', () => {
    const zoe = { id: 'u8', name: 'Zoe', email: 'zoe@example.com' };
    const realmGrant: GrantRow = {
        ...base, id: 'g8', role: 'admin', realm: 'greece',
        user: { id: 'u9', email: 'rena@example.com', name: 'Rena', isMachine: false }, status: 'active',
    };
    const anna = { id: 'u1', name: 'Anna', email: 'anna@example.com' };
    const page = (superAdmins = [zoe, anna]) =>
        render(<TeamTable grants={[cityGrant, realmGrant]} scopes={scopes} superadmin superAdmins={superAdmins} viewerId="viewer" />);
    const chooseAthens = async () => {
        await userEvent.click(screen.getByRole('combobox'));
        await userEvent.click(await screen.findByRole('option', { name: /Athens/ }));
    };

    it('stand in the list with no date and nothing to revoke', () => {
        page();
        const row = rowOf('Zoe');
        expect(within(row).getByText('role.superadmin')).toHaveAttribute('title', 'roleHint.superadmin');
        expect(within(row).getByText(/· wholePlatform$/)).toBeInTheDocument();
        expect(within(row).queryByRole('button')).not.toBeInTheDocument();
        expect(within(rowOf('Anna')).getAllByText(/^role\./).map((role) => role.textContent)).toEqual(['role.superadmin', 'role.admin']);
        expect(screen.getAllByText('Anna')).toHaveLength(1);
        expect(screen.queryByText('above.lead')).not.toBeInTheDocument();
    });

    it('leave the list of a city to a line that names them on hover', async () => {
        page();
        await chooseAthens();
        expect(rowOf('Anna')).toBeInTheDocument();
        expect(screen.queryByText('Zoe')).not.toBeInTheDocument();

        const line = screen.getByRole('button', { name: 'above.superadmins 2 and above.realm 1' });
        await userEvent.hover(line);
        const names = await screen.findByRole('dialog');
        expect(within(names).getAllByText(/@example\.com$/).map((email) => email.textContent)).toEqual(['anna@example.com', 'rena@example.com', 'zoe@example.com']);
        await userEvent.unhover(line);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('are the list of a city when the role menu asks for them, and leave its line', async () => {
        page();
        await chooseAthens();
        await userEvent.click(screen.getByRole('button', { name: 'dialog.role' }));
        await userEvent.click(await screen.findByRole('menuitemradio', { name: 'role.superadmin 2' }));
        expect(rowOf('Zoe')).toBeInTheDocument();
        expect(rowOf('Anna')).toBeInTheDocument();
        expect(screen.queryByText('role.admin')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'above.realm 1' })).toBeInTheDocument();
    });

    it('stay open after a click, until Escape', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        await userEvent.click(line);
        await userEvent.unhover(line);
        await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(line).toHaveFocus();
    });

    it('stay open after a click on an email in them, and Escape gives the focus back', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        await userEvent.hover(line);
        await userEvent.click(within(await screen.findByRole('dialog')).getByText('zoe@example.com'));
        await userEvent.unhover(screen.getByRole('dialog'));
        await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(line).toHaveFocus();
    });

    it('leave the focus in the search while a hover shows them', async () => {
        page();
        await chooseAthens();
        const search = screen.getByRole('searchbox');
        act(() => search.focus());
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        await userEvent.hover(line);
        await screen.findByRole('dialog');
        expect(search).toHaveFocus();
        await userEvent.unhover(line);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(search).toHaveFocus();
    });

    it('open on a tap, and close on the next one', async () => {
        page();
        await chooseAthens();
        const target = screen.getByRole('button', { name: /^above\.superadmins/ });
        await userEvent.pointer({ keys: '[TouchA]', target });
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        await userEvent.pointer({ keys: '[TouchA]', target });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('open with the keyboard, and Escape gives the focus back to the line', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        act(() => line.focus());
        await userEvent.keyboard('{Enter}');
        await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(line).toHaveFocus();
    });

    it('are not counted for a viewer whose page has none', async () => {
        page([]);
        expect(screen.queryByText('role.superadmin')).not.toBeInTheDocument();
        await chooseAthens();
        expect(screen.getByRole('button', { name: 'above.realm 1' })).toBeInTheDocument();
        expect(screen.queryByText(/superadmins/)).not.toBeInTheDocument();
    });

    it('stay open while the mouse moves from the line to them, and close when it leaves them', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        await userEvent.hover(line);
        const names = await screen.findByRole('dialog');
        await userEvent.unhover(line);
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        await userEvent.hover(names);
        await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
        expect(names).toBeInTheDocument();
        await userEvent.unhover(names);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('have no line of nobody', async () => {
        render(<TeamTable grants={[cityGrant]} scopes={scopes} superadmin superAdmins={[zoe]} viewerId="viewer" />);
        await chooseAthens();
        expect(screen.getByRole('button', { name: 'above.superadmins 1' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'dialog.role' }));
        await userEvent.click(await screen.findByRole('menuitemradio', { name: 'role.superadmin 1' }));
        expect(rowOf('Zoe')).toBeInTheDocument();
        expect(screen.queryByText('above.lead')).not.toBeInTheDocument();
    });

    it('do not open for a finger that starts a scroll on the line', async () => {
        page();
        await chooseAthens();
        await userEvent.pointer({ keys: '[TouchA>]', target: screen.getByRole('button', { name: /^above\.superadmins/ }) });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('close on a second click of the mouse', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        const user = userEvent.setup();
        await user.click(line);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await user.click(line);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('give the focus back to the line on Escape after a hover, a click and a click on an email', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        const user = userEvent.setup();
        await user.hover(line);
        const names = await screen.findByRole('dialog');
        await user.click(line);
        await user.click(within(names).getByText('zoe@example.com'));
        expect(names).toHaveFocus();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await waitFor(() => expect(line).toHaveFocus());
    });

    it('close on Shift+Tab after a hover and a click, and leave the focus where it went', async () => {
        page();
        await chooseAthens();
        const line = screen.getByRole('button', { name: /^above\.superadmins/ });
        const user = userEvent.setup();
        await user.hover(line);
        await screen.findByRole('dialog');
        await user.click(line);
        expect(line).toHaveFocus();
        await user.tab({ shift: true });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(line).not.toHaveFocus();
        expect(document.body).not.toHaveFocus();
    });

    it('close on a press outside, and leave the focus where the press put it', async () => {
        page();
        await chooseAthens();
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: /^above\.superadmins/ }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await user.click(screen.getByRole('searchbox'));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(screen.getByRole('searchbox')).toHaveFocus();
    });

    it('are counted by the line of a city only when the search finds them', async () => {
        page();
        await chooseAthens();
        await userEvent.type(screen.getByRole('searchbox'), 'zoe');
        expect(screen.getByText('filters.noMatch')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'above.superadmins 1' }));
        expect(within(screen.getByRole('dialog')).getAllByText(/@example\.com$/).map((email) => email.textContent)).toEqual(['zoe@example.com']);

        await userEvent.clear(screen.getByRole('searchbox'));
        expect(screen.getByRole('button', { name: 'above.superadmins 2 and above.realm 1' })).toBeInTheDocument();
        await userEvent.type(screen.getByRole('searchbox'), 'nobody');
        expect(screen.queryByText('above.lead')).not.toBeInTheDocument();
    });

    it('stay closed when the line comes back after a search that found nobody', async () => {
        page();
        await chooseAthens();
        const search = screen.getByRole('searchbox');
        await userEvent.click(search);
        await userEvent.hover(screen.getByRole('button', { name: /^above\.superadmins/ }));
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        await userEvent.keyboard('nobody');
        expect(screen.queryByText('above.lead')).not.toBeInTheDocument();
        await userEvent.clear(search);
        expect(screen.getByText('above.lead', { exact: false })).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
});
