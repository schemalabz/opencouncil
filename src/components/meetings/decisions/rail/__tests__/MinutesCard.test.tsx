import { render, screen, fireEvent } from '@testing-library/react';
import { MinutesCard } from '../MinutesCard';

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
            readiness={{ subjects: 12, undecided: 3, unpublished: 0, unread: 0 }}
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
        renderCard({ readiness: { subjects: 12, undecided: 3, unpublished: 0, unread: 0 } });
        expect(screen.getByText('rail.minutesUndecided{"n":3}')).toBeInTheDocument();
        expect(screen.getByText('rail.minutesUndecidedHint{"n":3}')).toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('states the count as a fact, never as an error', () => {
        const { container } = renderCard({ readiness: { subjects: 12, undecided: 3, unpublished: 0, unread: 0 } });
        expect(screen.getByText('rail.minutesUndecided{"n":3}')).toHaveClass('text-amber-700');
        expect(container.querySelector('[class*="destructive"]')).toBeNull();
    });

    it('says that a decision is not published, and not that the record is complete, for a number that the office typed', () => {
        renderCard({ readiness: { subjects: 12, undecided: 0, unpublished: 2, unread: 0 } });
        expect(screen.getByText('rail.minutesUnpublished{"n":2}')).toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('reports a complete record with no second line', () => {
        renderCard({ readiness: { subjects: 12, undecided: 0, unpublished: 0, unread: 0 } });
        expect(screen.getByText('rail.minutesAllDecided')).toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUndecided/)).not.toBeInTheDocument();
    });

    it('is not green while a decision is unread, and says that a poll reads it', () => {
        renderCard({ readiness: { subjects: 12, undecided: 0, unpublished: 0, unread: 1 } });
        expect(screen.getByText('rail.minutesUnread{"n":1}')).toHaveClass('text-amber-700');
        expect(screen.getByText('rail.minutesUnreadHint{"n":1}')).toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUndecided/)).not.toBeInTheDocument();
    });

    it('tells everyone else that we work on it, with nothing to do and no warning colour', () => {
        renderCard({ isSuperAdmin: false, readiness: { subjects: 12, undecided: 0, unpublished: 0, unread: 1 } });
        expect(screen.getByText('rail.minutesProcessing{"n":1}')).not.toHaveClass('text-amber-700');
        expect(screen.getByText('rail.minutesProcessingHint{"n":1}')).toBeInTheDocument();
        expect(screen.queryByText(/rail\.minutesUnread/)).not.toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('tells the links that wait for a click from the readings that wait for us', () => {
        renderCard({ isSuperAdmin: false, toRead: 2, readiness: { subjects: 12, undecided: 0, unpublished: 0, unread: 3 } });
        expect(screen.getByText('rail.minutesToRead{"n":2}')).toHaveClass('text-amber-700');
        expect(screen.getByText('rail.minutesProcessing{"n":1}')).toBeInTheDocument();
    });

    it('never says that there is nothing to do while links wait for a click', () => {
        renderCard({ isSuperAdmin: false, toRead: 2, readiness: { subjects: 12, undecided: 0, unpublished: 0, unread: 2 } });
        expect(screen.queryByText(/rail\.minutesProcessing/)).not.toBeInTheDocument();
        expect(screen.queryByText('rail.minutesAllDecided')).not.toBeInTheDocument();
    });

    it('promises no poll for a body with no reading rules', () => {
        renderCard({ readsDecisions: false, readiness: { subjects: 12, undecided: 2, unpublished: 0, unread: 10 } });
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
        renderCard({ readiness: { subjects: 0, undecided: 0, unpublished: 0, unread: 0 } });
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
