import { render, screen, fireEvent } from '@testing-library/react';
import type { MissingValue } from '@/lib/minutes/types';
import { MinutesCard } from '../MinutesCard';
import elAdmin from '../../../../../../messages/el/admin.json';
import enAdmin from '../../../../../../messages/en/admin.json';
import frAdmin from '../../../../../../messages/fr/admin.json';
import srAdmin from '../../../../../../messages/sr/admin.json';

jest.mock('next-intl', () => ({
    useTranslations: () => (key: string, params?: Record<string, unknown>) =>
        params ? `${key}${JSON.stringify(params)}` : key,
}));

function renderCard(overrides: Partial<React.ComponentProps<typeof MinutesCard>> = {}) {
    return render(
        <MinutesCard
            available
            onPreview={jest.fn()}
            onExport={jest.fn()}
            previewDisabled={false}
            readiness={{ subjects: 12, undecided: 3, unread: 0 }}
            readsDecisions
            toRead={0}
            isSuperAdmin
            onRederive={jest.fn()}
            isRederiving={false}
            showRederive={false}
            {...overrides}
        />
    );
}

describe('MinutesCard', () => {
    it('calls onPreview when the preview button is clicked', () => {
        const onPreview = jest.fn();
        renderCard({ onPreview });
        fireEvent.click(screen.getByText('previewMinutes'));
        expect(onPreview).toHaveBeenCalledTimes(1);
    });

    it('disables the preview button when previewDisabled is true', () => {
        renderCard({ previewDisabled: true });
        expect(screen.getByText('previewMinutes').closest('button')).toBeDisabled();
    });

    it('calls onExport when the export button is clicked', () => {
        const onExport = jest.fn();
        renderCard({ onExport });
        fireEvent.click(screen.getByText('exportDocx'));
        expect(onExport).toHaveBeenCalledTimes(1);
    });

    it('names the card after the document, not after its first button', () => {
        renderCard();
        expect(screen.getByText('rail.minutesTitle')).toBeInTheDocument();
    });

    it('always says where the minutes come from', () => {
        renderCard();
        expect(screen.getByText('rail.minutesProvenance')).toBeInTheDocument();
    });

    it('counts the subjects still without a decision, and says what the document will print', () => {
        renderCard({ readiness: { subjects: 12, undecided: 3, unread: 0 } });
        expect(screen.getByText('rail.minutesUndecided{"n":3}')).toBeInTheDocument();
        expect(screen.getByText('rail.minutesUndecidedHint{"n":3}')).toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('states the count as a fact, never as an error', () => {
        const { container } = renderCard({ readiness: { subjects: 12, undecided: 3, unread: 0 } });
        expect(screen.getByText('rail.minutesUndecided{"n":3}')).toHaveClass('text-amber-700');
        expect(container.querySelector('[class*="destructive"]')).toBeNull();
    });

    it('reports a complete record with no second line', () => {
        renderCard({ readiness: { subjects: 12, undecided: 0, unread: 0 } });
        expect(screen.getByText('rail.minutesAllDecided')).toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUndecided/)).not.toBeInTheDocument();
    });

    it('is not green while a decision is unread, and says that a poll reads it', () => {
        renderCard({ readiness: { subjects: 12, undecided: 0, unread: 1 } });
        expect(screen.getByText('rail.minutesUnread{"n":1}')).toHaveClass('text-amber-700');
        expect(screen.getByText('rail.minutesUnreadHint{"n":1}')).toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUndecided/)).not.toBeInTheDocument();
    });

    it('tells everyone else that we work on it, with nothing to do and no warning colour', () => {
        renderCard({ isSuperAdmin: false, readiness: { subjects: 12, undecided: 0, unread: 1 } });
        expect(screen.getByText('rail.minutesProcessing{"n":1}')).not.toHaveClass('text-amber-700');
        expect(screen.getByText('rail.minutesProcessingHint{"n":1}')).toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUnread/)).not.toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('tells the links that wait for a click from the readings that wait for us', () => {
        renderCard({ isSuperAdmin: false, toRead: 2, readiness: { subjects: 12, undecided: 0, unread: 3 } });
        expect(screen.getByText('rail.minutesToRead{"n":2}')).toHaveClass('text-amber-700');
        expect(screen.getByText('rail.minutesProcessing{"n":1}')).toBeInTheDocument();
    });

    it('never says that there is nothing to do while links wait for a click', () => {
        renderCard({ isSuperAdmin: false, toRead: 2, readiness: { subjects: 12, undecided: 0, unread: 2 } });
        expect(screen.queryByText(/rail\.minutesProcessing/)).not.toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('promises no poll for a body with no reading rules', () => {
        renderCard({ readsDecisions: false, readiness: { subjects: 12, undecided: 2, unread: 10 } });
        expect(screen.getByText('rail.minutesUndecided{"n":2}')).toBeInTheDocument();
        expect(screen.getByText('rail.minutesUnreadNoRulesHint{"n":10}')).toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUnreadHint/)).not.toBeInTheDocument();
    });

    it('names each value that the fixed sentences of the document print without (#1036)', () => {
        renderCard({ missingValues: ['invitationProtocol', 'sessionNumber'] });
        expect(screen.getByText('title')).toBeInTheDocument();
        expect(screen.getAllByRole('listitem').map(item => item.textContent))
            .toEqual(['values.invitationProtocol', 'values.sessionNumber']);
    });

    // G3 of #1050: the card says that the secretary is missing.
    it('names the secretary who signs the minutes when the body has none (#1050)', () => {
        renderCard({ missingValues: ['secretary'] });
        expect(screen.getByText('title')).toBeInTheDocument();
        expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['values.secretary']);
    });

    it('has a text for each value that can be missing, in each language', () => {
        // A record with each value as a key: a new value does not compile until it is here.
        const values: Record<MissingValue, true> = {
            invitationProtocol: true, presidentName: true, presidingPerson: true, secretary: true, bodyName: true,
            municipalityName: true, meetingKind: true, sessionNumber: true, meetingFormat: true, place: true,
        };
        for (const messages of [elAdmin, enAdmin, frAdmin, srAdmin]) {
            expect(Object.keys(messages.MinutesFixedSentences.values).sort()).toEqual(Object.keys(values).sort());
        }
        expect(elAdmin.MinutesFixedSentences.values.secretary).toContain('Γραμματέας');
    });

    it('says nothing about the fixed sentences when no value is missing', () => {
        renderCard();
        expect(screen.queryByText('title')).not.toBeInTheDocument();
        expect(screen.queryByRole('list')).not.toBeInTheDocument();
    });

    it('names no missing value for an authority that gets no minutes', () => {
        renderCard({ available: false, missingValues: ['invitationProtocol'] });
        expect(screen.queryByRole('list')).not.toBeInTheDocument();
    });

    it('offers no document for an authority that gets no minutes, and says so (#993)', () => {
        renderCard({ available: false, showRederive: true, send: <span>send line</span> });
        expect(screen.getByText('rail.regionMinutes')).toBeInTheDocument();
        expect(screen.queryByText('previewMinutes')).not.toBeInTheDocument();
        expect(screen.queryByText('exportDocx')).not.toBeInTheDocument();
        expect(screen.queryByText('send line')).not.toBeInTheDocument();
        // The re-derivation repairs the tables of the page, not the document.
        expect(screen.getByText('rederive')).toBeInTheDocument();
    });

    it('explains the unavailable preview when the meeting has no subjects, instead of only greying it', () => {
        renderCard({ readiness: { subjects: 0, undecided: 0, unread: 0 } });
        expect(screen.getByText('minutes.noSubjects')).toBeInTheDocument();
        expect(screen.getByText('previewMinutes').closest('button')).toBeDisabled();
        // A readiness line over zero subjects would report a readiness nobody asked about.
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUndecided/)).not.toBeInTheDocument();
    });
    it('says nothing about the document before the minutes snapshot has loaded', () => {
        // The counts used to come from the decisions payload, a separate
        // request: the card could report "all decided" over a preview and a
        // DOCX built from a different snapshot.
        renderCard({ readiness: null });
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUndecided/)).not.toBeInTheDocument();
        expect(screen.queryByText('minutes.noSubjects')).not.toBeInTheDocument();
        // The export still stands: the server builds it from its own read.
        expect(screen.getByText('exportDocx').closest('button')).not.toBeDisabled();
    });

    it('offers no re-derive without audit mode', () => {
        renderCard({ showRederive: false });
        expect(screen.queryByText('rederive')).not.toBeInTheDocument();
        expect(screen.queryByText('rederiveHint')).not.toBeInTheDocument();
    });

    it('offers the re-derive in audit mode, with when it is needed', () => {
        const onRederive = jest.fn();
        renderCard({ showRederive: true, onRederive });
        expect(screen.getByText('rederiveHint')).toBeInTheDocument();
        fireEvent.click(screen.getByText('rederive'));
        expect(onRederive).toHaveBeenCalledTimes(1);
    });
});
