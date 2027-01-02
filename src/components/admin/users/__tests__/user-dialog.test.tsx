import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserWithAdministers } from '@/lib/db/types';
import { UserDialog } from '../user-dialog';

jest.mock('@/hooks/use-toast', () => ({ toast: jest.fn() }));
jest.mock('@/hooks/useLocalizedValidation', () => ({ useValidationMessage: () => (message: string) => message }));

const cityAdmin = {
    id: 'u1', email: 'city@example.com', name: 'City Admin', isSuperAdmin: false, isMachine: false,
    administers: [{ id: 'adm1', role: 'admin', realm: null, city: { id: 'athens', name: 'Athens' }, party: null, person: null, administrativeBody: null }],
} as unknown as UserWithAdministers;

const paola = {
    id: 'bot-1', email: 'paola@machines.opencouncil.invalid', name: 'Paola', isSuperAdmin: true, isMachine: true,
    administers: [],
} as unknown as UserWithAdministers;

let fetchMock: jest.Mock;
beforeEach(() => {
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => [] }));
    global.fetch = fetchMock as unknown as typeof fetch;
});

const savedBody = () => {
    const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method);
    return { method: call?.[1].method, body: JSON.parse(call?.[1].body) };
};

describe('UserDialog grants', () => {
    it('opens a create with no grants after an edit of an admin', async () => {
        const { rerender } = render(<UserDialog open user={cityAdmin} onOpenChange={() => {}} />);
        expect(await screen.findByText(/Athens/)).toBeInTheDocument();

        rerender(<UserDialog open={false} user={cityAdmin} onOpenChange={() => {}} />);
        rerender(<UserDialog open user={undefined} machine onOpenChange={() => {}} />);

        await screen.findByText('New machine account');
        await waitFor(() => expect(screen.queryByText(/Athens/)).not.toBeInTheDocument());
    });
});

describe('UserDialog roles', () => {
    it('sends the grant with its role, and changes the role on the badge', async () => {
        render(<UserDialog open user={cityAdmin} onOpenChange={() => {}} />);
        const role = screen.getByRole('combobox', { name: 'Role on Athens' });
        expect(role).toHaveValue('admin');
        await userEvent.selectOptions(role, 'records');

        await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(savedBody().method).toBe('PUT'));
        expect(savedBody().body.administers).toEqual([
            { role: 'records', realm: null, cityId: 'athens', partyId: null, personId: null, administrativeBodyId: null },
        ]);
    });

    // The team page can give one account two roles on one city.
    it('offers a badge only the roles that the other badges of its entity do not hold', async () => {
        const twoRoles = { ...cityAdmin, administers: [
            { id: 'adm1', role: 'records', realm: null, city: { id: 'athens', name: 'Athens' }, party: null, person: null, administrativeBody: null },
            { id: 'adm3', role: 'meetings', realm: null, city: { id: 'athens', name: 'Athens' }, party: null, person: null, administrativeBody: null },
        ] } as unknown as UserWithAdministers;
        render(<UserDialog open user={twoRoles} onOpenChange={() => {}} />);
        const [records, meetings] = screen.getAllByRole('combobox', { name: 'Role on Athens' });
        expect(records).toHaveValue('records');
        expect(screen.getAllByRole('option', { name: 'meetings' })[0]).toBeDisabled();
        expect(screen.getAllByRole('option', { name: 'records' })[1]).toBeDisabled();

        await userEvent.selectOptions(records, 'meetings');
        expect(records).toHaveValue('records');
        expect(meetings).toHaveValue('meetings');
    });

    it('shows a realm grant and sends it as a realm', async () => {
        const realmAdmin = { ...cityAdmin, administers: [{ id: 'adm2', role: 'admin', realm: 'greece', city: null, party: null, person: null, administrativeBody: null }] } as unknown as UserWithAdministers;
        render(<UserDialog open user={realmAdmin} onOpenChange={() => {}} />);
        expect(screen.getByRole('combobox', { name: 'Role on opencouncil.gr' })).toHaveValue('admin');

        await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(savedBody().method).toBe('PUT'));
        expect(savedBody().body.administers).toEqual([
            { role: 'admin', realm: 'greece', cityId: null, partyId: null, personId: null, administrativeBodyId: null },
        ]);
    });

    it('offers only admin on a party or a person, and every role on a city', () => {
        const mixed = { ...cityAdmin, administers: [
            ...cityAdmin.administers,
            { id: 'admParty', role: 'admin', realm: null, city: null, party: { id: 'p1', name: 'Greens', city: { id: 'athens', name: 'Athens' } }, person: null, administrativeBody: null },
            { id: 'admPerson', role: 'admin', realm: null, city: null, party: null, person: { id: 'n1', name: 'Ada', city: { id: 'athens', name: 'Athens' } }, administrativeBody: null },
        ] } as unknown as UserWithAdministers;
        render(<UserDialog open user={mixed} onOpenChange={() => {}} />);

        const options = (name: string) => [...(screen.getByRole('combobox', { name }) as HTMLSelectElement).options].map((option) => option.value);
        expect(options('Role on Athens')).toEqual(['admin', 'records', 'meetings', 'highlights', 'viewer']);
        expect(options('Role on Athens / Greens')).toEqual(['admin']);
        expect(options('Role on Athens / Ada')).toEqual(['admin']);
    });
});

describe('UserDialog for a machine account', () => {
    it('creates from a label, shows the address it gets, and sends no email', async () => {
        render(<UserDialog open machine onOpenChange={() => {}} />);
        await userEvent.type(screen.getByLabelText('Label'), 'Athens importer');
        expect(screen.getByText('athens-importer@machines.opencouncil.invalid')).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(savedBody().method).toBe('POST'));
        expect(savedBody().body).toMatchObject({ isMachine: true, label: 'Athens importer' });
        expect(savedBody().body).not.toHaveProperty('email');
    });

    it('refuses a label with no Latin letter or digit before any request', async () => {
        render(<UserDialog open machine onOpenChange={() => {}} />);
        await userEvent.type(screen.getByLabelText('Label'), 'Παόλα');
        expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    });

    it('edits the name and rights, shows the address as fixed text, and offers no delete', async () => {
        render(<UserDialog open user={paola} onOpenChange={() => {}} onDelete={() => {}} />);
        expect(screen.getByText('paola@machines.opencouncil.invalid')).toBeInTheDocument();
        expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(savedBody().method).toBe('PUT'));
        expect(savedBody().body).toMatchObject({ id: 'bot-1', name: 'Paola', isSuperAdmin: true });
        expect(savedBody().body).not.toHaveProperty('email');
    });
});

describe('UserDialog email of a person', () => {
    it('keeps the email locked on an edit, and sends none, until the admin asks to change it', async () => {
        render(<UserDialog open user={cityAdmin} onOpenChange={() => {}} />);
        expect(screen.getByLabelText('Email')).toBeDisabled();

        await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(savedBody().method).toBe('PUT'));
        expect(savedBody().body).not.toHaveProperty('email');
    });

    it('sends the new email once the admin unlocks it', async () => {
        render(<UserDialog open user={cityAdmin} onOpenChange={() => {}} />);
        await userEvent.click(screen.getByRole('button', { name: 'Change email' }));
        const email = screen.getByLabelText('Email');
        expect(email).toBeEnabled();
        expect(email).toHaveFocus();
        await userEvent.clear(email);
        await userEvent.type(email, 'new@example.com');

        await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(savedBody().body).toMatchObject({ email: 'new@example.com' }));
    });

    it('locks the email again when the dialog reopens', async () => {
        const { rerender } = render(<UserDialog open user={cityAdmin} onOpenChange={() => {}} />);
        await userEvent.click(screen.getByRole('button', { name: 'Change email' }));
        rerender(<UserDialog open={false} user={cityAdmin} onOpenChange={() => {}} />);
        rerender(<UserDialog open user={cityAdmin} onOpenChange={() => {}} />);
        expect(screen.getByLabelText('Email')).toBeDisabled();
    });

    it('asks for an email on a create, with no lock', () => {
        render(<UserDialog open onOpenChange={() => {}} />);
        expect(screen.getByLabelText('Email')).toBeEnabled();
        expect(screen.queryByRole('button', { name: 'Change email' })).not.toBeInTheDocument();
    });
});
