import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { LinkPanel } from '../LinkPanel';
import messages from '../../../../../messages/el/admin.json';

const candidate = { id: 'c1', decisionNumber: '670/2026', title: 'Έγκριση απόφασης Δημάρχου', ada: 'ΨΞΚ1', publishDate: '2026-07-24' };
const props = {
    subjectLabel: 'το θέμα 30',
    hasAgendaNumber: true,
    current: null,
    rows: [{ kind: 'free' as const, candidate, likely: true, elsewhere: null }],
    query: '',
    onQueryChange: jest.fn(),
    confirm: null,
    onAskConfirm: jest.fn(),
    onCancelConfirm: jest.fn(),
    onConfirm: jest.fn(),
    onLink: jest.fn(),
    offerableCount: 1,
    renderAdaStep: ({ noCandidates }: { noCandidates: boolean }) => <div>ada-step {String(noCandidates)}</div>,
    renderManualStep: () => <div>manual-step</div>,
    renderEntryStep: null,
    renderTitleForm: null,
    startWithEntry: false,
    onOpenDocument: jest.fn(),
    onClose: jest.fn(),
    saving: false,
    error: null,
    onRetry: jest.fn(),
};

const renderPanel = (overrides = {}) => render(
    <NextIntlClientProvider locale="el" messages={{ admin: messages }}>
        <LinkPanel {...props} {...overrides} />
    </NextIntlClientProvider>,
);

describe('LinkPanel', () => {
    it('asks which decision belongs to this subject, naming it', () => {
        renderPanel();
        expect(screen.getByRole('heading', { name: /Ποια απόφαση αντιστοιχεί στο θέμα 30/ })).toBeInTheDocument();
    });

    it('marks the resolver proposal without showing a number', () => {
        renderPanel();
        expect(screen.getByText('Μάλλον ταιριάζει')).toBeInTheDocument();
        expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    });

    it('links a free decision straight away, with no confirmation in between', async () => {
        const onLink = jest.fn();
        renderPanel({ onLink });
        await userEvent.click(screen.getByRole('button', { name: 'Σύνδεση της απόφασης 670/2026 με το θέμα 30' }));
        expect(onLink).toHaveBeenCalledWith('c1');
        expect(props.onAskConfirm).not.toHaveBeenCalled();
    });

    it('asks before taking a decision another subject holds', async () => {
        const onAskConfirm = jest.fn();
        renderPanel({
            onAskConfirm,
            rows: [{ kind: 'linkedElsewhere' as const, candidate, likely: false, elsewhere: { id: 's2', label: 'το θέμα 24' } }],
        });
        await userEvent.click(screen.getByRole('button', { name: 'Μεταφορά της απόφασης 670/2026 στο θέμα 30' }));
        expect(onAskConfirm).toHaveBeenCalledWith({ kind: 'move', candidateId: 'c1', from: 'το θέμα 24' });
    });

    it('says a move empties the other row before it happens', () => {
        renderPanel({ confirm: { kind: 'move', candidateId: 'c1', from: 'το θέμα 24' } });
        expect(screen.getByText(/μένει χωρίς απόφαση/)).toBeInTheDocument();
    });

    it('warns that a hand-added decision is deleted for good, not returned', () => {
        renderPanel({
            current: { id: 'current1', number: '723', title: null, reversible: false },
            confirm: { kind: 'unlink', current: { number: '723', reversible: false } },
        });
        expect(screen.getByText(/διαγράφεται οριστικά/)).toBeInTheDocument();
    });

    it('promises a Diavgeia decision comes back, when it does', () => {
        renderPanel({
            current: { id: 'current1', number: '643/2026', title: null, reversible: true },
            confirm: { kind: 'unlink', current: { number: '643/2026', reversible: true } },
        });
        expect(screen.getByText(/επιστρέφει στις αποφάσεις χωρίς θέμα/)).toBeInTheDocument();
    });

    it('opens the current decision by its id, not its number', async () => {
        const onOpenDocument = jest.fn();
        renderPanel({
            current: { id: 'current1', number: '723', title: null, reversible: false },
            rows: [],
            onOpenDocument,
        });
        await userEvent.click(screen.getByRole('button', { name: 'Άνοιγμα εγγράφου της απόφασης 723' }));
        expect(onOpenDocument).toHaveBeenCalledWith('current1');
    });

    it('renders correctly for a subject with no agenda number', () => {
        renderPanel({ subjectLabel: 'το θέμα «Πληρεξουσιότητα Τακόπουλου»', hasAgendaNumber: false });
        expect(
            screen.getByRole('heading', { name: 'Ποια απόφαση αντιστοιχεί στο θέμα «Πληρεξουσιότητα Τακόπουλου»;' }),
        ).toBeInTheDocument();
    });

    it('labels every row button with the plain outcome word', () => {
        // The panel sits under the subject's row, so the visible text need not
        // repeat the subject; the aria-label still names both.
        renderPanel();
        const button = screen.getByRole('button', { name: 'Σύνδεση της απόφασης 670/2026 με το θέμα 30' });
        expect(button.textContent).toBe('Σύνδεση');
    });

    it('shows the outgoing and incoming numbers when replacing a linked decision', () => {
        renderPanel({
            current: { id: 'current1', number: '723', title: null, reversible: true },
            confirm: { kind: 'replace', candidateId: 'c1', current: { number: '723', reversible: true } },
        });
        expect(screen.getByText('723')).toHaveClass('line-through');
        expect(screen.getByText('670/2026')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Αντικατάσταση' })).toBeInTheDocument();
    });

    it('names each row control by the decision it acts on', () => {
        // Eight rows of "Άνοιγμα" and "Σύνδεση" are one control repeated, as
        // far as a screen reader listing them can tell.
        const second = { id: 'c2', decisionNumber: '671/2026', title: 'Άλλη', ada: 'ΨΞΚ2', publishDate: null };
        renderPanel({
            rows: [
                { kind: 'free' as const, candidate, likely: true, elsewhere: null },
                { kind: 'free' as const, candidate: second, likely: false, elsewhere: null },
            ],
        });
        expect(screen.getByRole('button', { name: 'Άνοιγμα εγγράφου της απόφασης 670/2026' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Άνοιγμα εγγράφου της απόφασης 671/2026' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Σύνδεση της απόφασης 671/2026 με το θέμα 30' })).toBeInTheDocument();
    });

    it('gives a candidate row its title in full, and on hover when it is shortened', () => {
        // The title used to share one flex line with the chip, the date, the
        // open link and the action button, which cut it to a few characters.
        const long = { ...candidate, title: 'Έγκριση παροχής εντολής και πληρεξουσιότητας σε δικηγόρο για υπόθεση συμβασιούχων' };
        renderPanel({ rows: [{ kind: 'free' as const, candidate: long, likely: false, elsewhere: null }] });
        expect(screen.getByTitle(long.title)).toHaveTextContent(long.title);
    });

    it('explains an empty result and offers the way out', () => {
        renderPanel({ rows: [], query: '689' });
        expect(screen.getByText(/Καμία απόφαση με αριθμό 689/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Προσθήκη με ΑΔΑ/ })).toBeInTheDocument();
    });

    it('keeps the panel open on a failure and says nothing changed', () => {
        renderPanel({ error: 'boom' });
        expect(screen.getByText(/Δεν άλλαξε τίποτα/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Δοκιμή ξανά/ })).toBeInTheDocument();
    });

    it('opens on the ΑΔΑ step when no decision is free to link', () => {
        renderPanel({ rows: [], offerableCount: 0 });
        expect(screen.getByText('ada-step true')).toBeInTheDocument();
    });

    it('leaves the title to the ΑΔΑ step and the manual form, which carry their own', async () => {
        const current = { id: 'd1', number: '640/2026', title: 'Παλιά απόφαση', reversible: true };
        renderPanel({ current });
        expect(screen.getByRole('heading', { name: /Αλλαγή απόφασης για το θέμα 30/ })).toBeInTheDocument();
        expect(screen.getByText(/Τώρα:/)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: /Προσθήκη με ΑΔΑ/ }));
        expect(screen.getByText('ada-step false')).toBeInTheDocument();
        expect(screen.queryByRole('heading')).not.toBeInTheDocument();
        expect(screen.queryByText(/Τώρα:/)).not.toBeInTheDocument();
    });

    it('hands both steps the way to close the panel', async () => {
        const onClose = jest.fn();
        renderPanel({
            onClose,
            renderAdaStep: ({ onClose: close }: { onClose: () => void }) => <button onClick={close}>ada-close</button>,
            renderManualStep: ({ onClose: close }: { onClose: () => void }) => <button onClick={close}>manual-close</button>,
        });
        await userEvent.click(screen.getByRole('button', { name: /Προσθήκη με ΑΔΑ/ }));
        await userEvent.click(screen.getByRole('button', { name: 'ada-close' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows no panel title over the manual form', async () => {
        renderPanel();
        await userEvent.click(screen.getByRole('button', { name: 'Χειροκίνητη προσθήκη' }));
        expect(screen.getByText('manual-step')).toBeInTheDocument();
        expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    });

    it('offers no ΑΔΑ search for a meeting that takes no decisions', () => {
        renderPanel({ rows: [], offerableCount: 0, renderAdaStep: null });
        expect(screen.getByText('manual-step')).toBeInTheDocument();
        expect(screen.queryByText(/ada-step/)).not.toBeInTheDocument();
    });

    it('offers no way back when there is neither a list nor an ΑΔΑ step', () => {
        const renderManualStep = jest.fn(() => <div>manual-step</div>);
        renderPanel({ rows: [], offerableCount: 0, renderAdaStep: null, renderManualStep });
        expect(renderManualStep).toHaveBeenCalledWith(expect.objectContaining({ onBack: null }));
    });

    it('lists no ΑΔΑ route for a meeting that takes no decisions', () => {
        renderPanel({ renderAdaStep: null });
        expect(screen.queryByRole('button', { name: /Προσθήκη με ΑΔΑ/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Χειροκίνητη προσθήκη' })).toBeInTheDocument();
    });

    it('opens on the list when a decision is free to link, and reaches both other routes', async () => {
        renderPanel();
        expect(screen.getByText('670/2026')).toBeInTheDocument();
        expect(screen.getByText('Έγκριση απόφασης Δημάρχου')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Χειροκίνητη προσθήκη' }));
        expect(screen.getByText('manual-step')).toBeInTheDocument();
    });

    it('shows the first eight rows and a count of the rest', async () => {
        const rows = Array.from({ length: 10 }, (_, i) => ({
            kind: 'free' as const, likely: false, elsewhere: null,
            candidate: { ...candidate, id: `c${i}`, decisionNumber: `${i + 1}/2026` },
        }));
        renderPanel({ rows, offerableCount: 10 });
        expect(screen.queryByText('10/2026')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Εμφάνιση όλων (10)' }));
        expect(screen.getByText('10/2026')).toBeInTheDocument();
    });

    // jsdom applies no stylesheet, so this checks the class the panel carries,
    // not a measured indent. The panel opens under a table row, so it lines its
    // contents up with the Θέμα column — from `md` up, where that column exists.
    it('carries the table-alignment indent, at the width where the column exists', () => {
        const { container } = renderPanel();
        expect(container.firstElementChild).toHaveClass('md:pl-20');
        expect(container.firstElementChild?.className).not.toMatch(/(^| )pl-20( |$)/);
    });

    it('keeps that indent on the confirmation strip, so the strip does not jump', () => {
        const { container } = renderPanel({ confirm: { kind: 'move', candidateId: 'c1', from: 'το θέμα 24' } });
        expect(container.firstElementChild).toHaveClass('md:pl-20');
    });

    it('shows a failure from the ΑΔΑ form while that form is open, not just the search list', async () => {
        // The error strip used to live inside the branch rendered only when
        // the ΑΔΑ form was closed — a write submitted from the open ΑΔΑ form
        // could fail and leave nothing on screen to say so.
        renderPanel({ error: 'Η απόφαση ΨΞΚ1ΩΗΔ-Α1Β είναι ήδη συνδεδεμένη με το θέμα 30.' });
        await userEvent.click(screen.getByRole('button', { name: /Προσθήκη με ΑΔΑ/ }));
        expect(screen.getByText('ada-step false')).toBeInTheDocument();
        expect(screen.getByText(/Δεν άλλαξε τίποτα/)).toBeInTheDocument();
        expect(screen.getByText(/είναι ήδη συνδεδεμένη με το θέμα 30/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Δοκιμή ξανά/ })).toBeInTheDocument();
    });

    describe('the way to the entry of an item for which Diavgeia has nothing, after the days for the Πίνακας', () => {
        const older = { rows: [], offerableCount: 0, startWithEntry: false };
        const notPublishedYet = messages.decisionsPage.panel.notPublishedYet;

        it.each([
            ['the ΑΔΑ step', 'ada-step true', {}],
            ['the PDF step', 'manual-step', { renderAdaStep: null }],
        ])('opens on %s and reaches the entry form', async (_, first, over) => {
            renderPanel({ ...older, renderEntryStep: () => <div>entry-step</div>, ...over });
            expect(screen.getByText(first)).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: notPublishedYet }));
            expect(screen.getByText('entry-step')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: notPublishedYet })).not.toBeInTheDocument();
        });

        it('has no way to the form on an item that the office cannot enter', () => {
            renderPanel(older);
            expect(screen.queryByRole('button', { name: notPublishedYet })).not.toBeInTheDocument();
        });

        it('shows the way one time in the list', () => {
            renderPanel({ renderEntryStep: () => <div>entry-step</div> });
            expect(screen.getAllByRole('button', { name: notPublishedYet })).toHaveLength(1);
        });
    });

    describe('the number that the office searched for', () => {
        const form = ({ number, toList }: { number: string; toList: (() => void) | null }) => <div><output>{`«${number}»`}</output><button onClick={toList!}>list</button></div>;
        const tree = (query: string, over = {}) => (
            <NextIntlClientProvider locale="el" messages={{ admin: messages }}><LinkPanel {...props} renderEntryStep={form} query={query} {...over} /></NextIntlClientProvider>
        );
        const goToForm = (name = messages.decisionsPage.panel.notPublishedYet) => userEvent.click(screen.getByRole('button', { name }));

        it.each([['637', '637'], [' 637/2026 ', '637/2026'], ['637 / 2026', '637 / 2026'], ['637-2026', '637-2026'], ['δικηγόρο', ''], ['9ΙΝ3ΩΡΦ', '']])('comes into the form from the search «%s» as «%s»', async (query, number) => {
            render(tree(query));
            await goToForm();
            expect(screen.getByText(`«${number}»`)).toBeVisible();
        });

        it('stays in the form when the search changes later, until the office goes to the form with another number', async () => {
            const { rerender } = render(tree('637'));
            await goToForm();
            for (const [query, number] of [['', '637'], ['δικηγόρο', '637'], ['700', '700']]) {
                await userEvent.click(screen.getByRole('button', { name: 'list' }));
                rerender(tree(query));
                await goToForm();
                expect(screen.getByText(`«${number}»`)).toBeVisible();
            }
        });

        it('does not come into the form of an item with a document: the search is for another document', async () => {
            render(tree('637', { current: { id: 'd1', number: '643/2026', title: null, reversible: true, holdsEntry: true } }));
            await goToForm(messages.decisionsPage.panel.backToEntry);
            expect(screen.getByText('«»')).toBeVisible();
        });
    });

    describe('the way to the document of a row', () => {
        const current = { id: 'd1', number: '643/2026', title: null, reversible: true, holdsEntry: true };
        const entered = { current, startWithEntry: true, renderEntryStep: () => <div>entry-step</div> };
        const toDocument = messages.decisionsPage.panel.toDocument;
        const unlink = 'Αφαίρεση της 643/2026 χωρίς αντικατάσταση';

        it.each([
            ['other decisions to offer', {}],
            ['no other decision to offer', { rows: [], offerableCount: 0 }],
        ])('reaches the unlink from the form of an entered item, with %s, and the unlink asks first', async (_, offered) => {
            const onAskConfirm = jest.fn();
            const onConfirm = jest.fn();
            renderPanel({ ...entered, ...offered, onAskConfirm, onConfirm });
            expect(screen.getByText('entry-step')).toBeInTheDocument();

            await userEvent.click(screen.getByRole('button', { name: toDocument }));
            expect(screen.getByText('entry-step')).not.toBeVisible();
            await userEvent.click(screen.getByRole('button', { name: unlink }));
            expect(onAskConfirm).toHaveBeenCalledWith({ kind: 'unlink', current: { number: '643/2026', reversible: true } });
            expect(onConfirm).not.toHaveBeenCalled();
        });

        it('goes back to the form, with what is typed in it, from each other step and from a cancelled confirmation', async () => {
            const form = { renderEntryStep: ({ toList, toAda, toManual }: { toList: (() => void) | null; toAda: (() => void) | null; toManual: () => void }) => (
                <div>
                    <input aria-label="number" />
                    <button onClick={toList!}>list</button><button onClick={toAda!}>ada</button><button onClick={toManual}>pdf</button>
                </div>
            ) };
            const back = messages.decisionsPage.panel.backToEntry;
            const tree = (over = {}) => <NextIntlClientProvider locale="el" messages={{ admin: messages }}><LinkPanel {...props} {...entered} {...form} {...over} /></NextIntlClientProvider>;
            const { rerender } = render(tree());
            await userEvent.type(screen.getByRole('textbox', { name: 'number' }), '643');
            for (const step of ['list', 'ada', 'pdf']) {
                await userEvent.click(screen.getByRole('button', { name: step }));
                expect(screen.queryByRole('textbox', { name: 'number' })).not.toBeInTheDocument();
                // The document is linked, so the way back does not say that nothing is published.
                expect(screen.queryByRole('button', { name: messages.decisionsPage.panel.notPublishedYet })).not.toBeInTheDocument();
                await userEvent.click(screen.getByRole('button', { name: back }));
                expect(screen.getByRole('textbox', { name: 'number' })).toHaveValue('643');
            }
            rerender(tree({ confirm: { kind: 'unlink', current: { number: '643/2026', reversible: true } } }));
            expect(screen.queryByRole('textbox', { name: 'number' })).not.toBeInTheDocument();
            rerender(tree());
            expect(screen.getByRole('textbox', { name: 'number' })).toHaveValue('643');
        });

        it('shows no search field over an empty list', async () => {
            renderPanel({ ...entered, rows: [], offerableCount: 0 });
            await userEvent.click(screen.getByRole('button', { name: toDocument }));
            expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
            expect(screen.getByText(messages.decisionsPage.panel.noCandidatesNote)).toBeInTheDocument();
        });

        it('has no link in the form of an item with no document', () => {
            renderPanel({ ...entered, current: null });
            expect(screen.queryByRole('button', { name: toDocument })).not.toBeInTheDocument();
        });

        it.each([
            ['the ΑΔΑ step', {}],
            ['the PDF step', { renderAdaStep: null }],
        ])('reaches the unlink from %s when it opens first because no other decision is free', async (_, over) => {
            renderPanel({ current: { ...current, holdsEntry: false }, rows: [], offerableCount: 0, ...over });
            await userEvent.click(screen.getByRole('button', { name: toDocument }));
            expect(screen.getByRole('button', { name: unlink })).toBeInTheDocument();
        });

        it('adds no second way to the list where the step has its own', async () => {
            renderPanel({ current });
            expect(screen.queryByRole('button', { name: toDocument })).not.toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: /Προσθήκη με ΑΔΑ/ }));
            expect(screen.queryByRole('button', { name: toDocument })).not.toBeInTheDocument();
        });

        it.each([
            ['unlink', { kind: 'unlink', current: { number: '643/2026', reversible: true } }],
            ['replace', { kind: 'replace', candidateId: 'c1', current: { number: '643/2026', reversible: true } }],
        ])('says at the %s that the entry stays, and only for an entered item', (_, confirm) => {
            const { unmount } = renderPanel({ ...entered, confirm });
            expect(screen.getByText(/Η 643\/2026 επιστρέφει στις αποφάσεις χωρίς θέμα\. Όσα καταχωρίσατε για το θέμα μένουν\./)).toBeInTheDocument();
            expect(screen.queryByText(/μένει χωρίς απόφαση/)).not.toBeInTheDocument();
            unmount();
            renderPanel({ current: { ...current, holdsEntry: false }, confirm });
            expect(screen.queryByText(/Όσα καταχωρίσατε/)).not.toBeInTheDocument();
        });
    });
});
