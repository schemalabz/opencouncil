import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import AdministrativeBodiesList from '@/components/cities/AdministrativeBodiesList';
import type { AdministrativeBodyWithSendSettings } from '@/lib/db/types';
import enMain from '../../../../messages/en.json';
import enAdmin from '../../../../messages/en/admin.json';
import enValidation from '../../../../messages/en/validation.json';

jest.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }));
jest.mock('@/lib/actions/documentTemplates', () => ({ getDocumentTemplateOptions: jest.fn(async () => []) }));

const messages = { ...enMain, admin: enAdmin, validation: enValidation } as AbstractIntlMessages;

const fetchMock = jest.fn();

beforeAll(() => {
    global.fetch = fetchMock;
    global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    // Radix asks an element about pointer capture; jsdom has none.
    Element.prototype.hasPointerCapture = jest.fn(() => false);
    Element.prototype.releasePointerCapture = jest.fn();
});

beforeEach(() => fetchMock.mockReset());

function renderList(ui: React.ReactElement) {
    return render(
        <NextIntlClientProvider locale="en" messages={messages} onError={() => undefined}>
            {ui}
        </NextIntlClientProvider>,
    );
}

// A body as GET /administrative-bodies answers it to an editor: the server
// read the stored conventions and gives the anchors their current names.
const BODY: AdministrativeBodyWithSendSettings = {
    id: 'b1',
    cityId: 'athens',
    name: 'Δημοτικό Συμβούλιο',
    name_en: 'City Council',
    type: 'council',
    tier: 'primary',
    youtubeChannelUrl: null,
    place: null,
    secretaryName: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    notificationBehavior: 'NOTIFICATIONS_APPROVAL',
    showUnreviewedTranscript: true,
    diavgeiaUnitIds: ['81689'],
    documentSendSettings: [],
    decisionConventions: {
        version: 1,
        rollCallLayout: 'present_and_absent',
        presentListMeaning: 'opening',
        attendanceChangeAnchors: ['phase', 'subject'],
        statesPerDecisionAttendance: false,
        statesPerVoteAbsence: false,
        usesSubstitutes: false,
        namedVoters: 'dissenters_only',
        mayorStatedSeparately: true,
        provenance: { source: 'profile', profiledAt: '2026-09-13T00:00:00.000Z', documentsSampled: 40 },
    },
};

describe('AdministrativeBodiesList', () => {
    it('opens a body with its conventions and saves it', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: 'b1' }) });
        const onUpdate = jest.fn();
        renderList(<AdministrativeBodiesList cityId="athens" authorityType="municipality" bodies={[BODY]} onUpdate={onUpdate} />);

        fireEvent.click(screen.getByRole('button', { name: 'Edit Body' }));
        expect(await screen.findByRole('checkbox', { name: enAdmin.conventions.attendanceChangeAnchors.phase.label })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: enAdmin.conventions.attendanceChangeAnchors.subject.label })).toBeChecked();

        fireEvent.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => expect(onUpdate).toHaveBeenCalled());
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/cities/athens/administrative-bodies/b1');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body)).toMatchObject({ name: 'Δημοτικό Συμβούλιο', diavgeiaUnitIds: '81689' });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    // #1050, G2: the form of a body holds the name of the secretary who signs the minutes.
    it('shows the stored name of the secretary and sends the edited name', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: 'b1' }) });
        const onUpdate = jest.fn();
        renderList(<AdministrativeBodiesList cityId="athens" authorityType="municipality" bodies={[{ ...BODY, secretaryName: 'Maria Clerk' }]} onUpdate={onUpdate} />);

        fireEvent.click(screen.getByRole('button', { name: 'Edit Body' }));
        const field = await screen.findByLabelText(enMain.AdministrativeBodiesList.secretaryName);
        expect(field).toHaveValue('Maria Clerk');

        fireEvent.change(field, { target: { value: 'Anna Clerk' } });
        fireEvent.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => expect(onUpdate).toHaveBeenCalled());
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ secretaryName: 'Anna Clerk' });
    });

    it('sends an empty name of the secretary for a body with none, which the route stores as no name', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: 'b1' }) });
        const onUpdate = jest.fn();
        renderList(<AdministrativeBodiesList cityId="athens" authorityType="municipality" bodies={[BODY]} onUpdate={onUpdate} />);

        fireEvent.click(screen.getByRole('button', { name: 'Edit Body' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

        await waitFor(() => expect(onUpdate).toHaveBeenCalled());
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).secretaryName).toBe('');
    });

    // A region gets no minutes (authorityHasDocument), so its body form has no name to print.
    it('shows no field for the secretary on the form of a body of a region', async () => {
        renderList(<AdministrativeBodiesList cityId="thessalia" authorityType="region" bodies={[BODY]} onUpdate={jest.fn()} />);

        fireEvent.click(screen.getByRole('button', { name: 'Edit Body' }));
        await screen.findByRole('button', { name: 'Update' });
        expect(screen.queryByLabelText(enMain.AdministrativeBodiesList.secretaryName)).not.toBeInTheDocument();
    });

    it('keeps an invalid address in view after its document is switched off, and saves nothing', async () => {
        renderList(<AdministrativeBodiesList cityId="athens" authorityType="municipality" bodies={[BODY]} onUpdate={jest.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit Body' }));

        const minutes = await screen.findByRole('switch', { name: 'Minutes' });
        fireEvent.click(minutes);
        fireEvent.change(screen.getByPlaceholderText('grammateia@municipality.gr'), { target: { value: 'not-an-address' } });
        fireEvent.click(minutes);
        expect(screen.queryByPlaceholderText('grammateia@municipality.gr')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Update' }));

        // The check fails on the hidden field: the field comes back with its message
        expect(await screen.findByPlaceholderText('grammateia@municipality.gr')).toHaveValue('not-an-address');
        expect(screen.getByText(enValidation.invalidEmail)).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
