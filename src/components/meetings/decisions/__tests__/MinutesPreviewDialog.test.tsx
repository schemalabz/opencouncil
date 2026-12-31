import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CLASSIFICATIONS } from '@/lib/minutes/classification';
import { MinutesPreviewDialog } from '../MinutesPreviewDialog';

jest.mock('next-intl', () => ({
    useTranslations: () => (key: string) => (key === 'adminOnly' ? 'Μόνο για διαχειριστές' : key),
    useLocale: () => 'el',
}));
jest.mock('@/components/meetings/CouncilMeetingDataContext', () => ({
    useCouncilMeetingData: () => ({
        meeting: { id: 'aug26_2026', cityId: 'zografou', name: 'Δημοτικό Συμβούλιο 26/08/26', name_en: null, kind: 'ordinary', dateTime: '2026-08-26T15:00:00Z', administrativeBody: null },
        city: { timezone: 'Europe/Athens' },
    }),
}));
const mockGetBlockLabels = jest.fn();
jest.mock('@/lib/actions/documentTemplates', () => ({
    getBlockLabels: (...args: unknown[]) => mockGetBlockLabels(...args),
}));
// The package reads a real DOCX file. Here it draws what it draws for the minutes: a
// bookmark is an empty span with the name as its id, and a link to a bookmark is an address.
// The first block of the template and the third print, the second prints nothing.
const mockRenderAsync = jest.fn(async (_file: Blob, pages: HTMLElement) => {
    pages.innerHTML = `<section>
        <p><span id="_block_0"></span><a href="#subject_s1">Το άλλο θέμα</a></p>
        <p><span id="_block_2"></span><span id="subject_s1"></span>ΘΕΜΑ 1</p>
        <p><span id="cls_SUBJECT_DISCUSSION_0"></span>Πρώτος λόγος</p>
        <p><span id="cls_VOTE_1"></span>Πρώτη ψήφος</p>
        <p><span id="cls_VOTE_2"></span>Δεύτερη ψήφος</p>
    </section>`;
});
jest.mock('docx-preview', () => ({ renderAsync: (file: Blob, pages: HTMLElement) => mockRenderAsync(file, pages) }));

const MINUTES_URL = '/api/cities/zografou/meetings/aug26_2026/minutes';
const fetchMock = jest.fn();
const originalFetch = global.fetch;
const scrollIntoView = jest.fn();
/** The answer of the minutes route. `blocks`: the types of the blocks, which only the file of a superadmin comes with. */
const fileAnswer = (status = 200, blocks: string | null = 'minutesTitlePage,rollCall,subjects') => ({
    ok: status < 400,
    status,
    headers: new Headers(blocks === null ? {} : { 'X-Document-Blocks': blocks }),
    blob: async () => new Blob(['a DOCX file']),
});
const serverAnswers = (status: number) => fetchMock.mockResolvedValue(fileAnswer(status));

beforeEach(() => {
    jest.clearAllMocks();
    serverAnswers(200);
    // The names of the platform, in an order that is not the order of the template
    mockGetBlockLabels.mockResolvedValue({
        subjects: { el: 'Θέματα', en: 'Subjects' },
        minutesTitlePage: { el: 'Εξώφυλλο', en: 'Title page' },
        rollCall: { el: 'Σύνθεση και παρουσίες', en: 'Composition and roll call' },
    });
    global.fetch = fetchMock;
    Element.prototype.scrollIntoView = scrollIntoView;
});
afterAll(() => { global.fetch = originalFetch; });

const renderDialog = (isSuperAdmin: boolean, open = true) => render(
    <MinutesPreviewDialog open={open} onOpenChange={() => {}} isSuperAdmin={isSuperAdmin} />,
);
/** The pages in the window. They are in a shadow root, before the style that the window adds. */
async function pages(): Promise<Element> {
    const region = await screen.findByRole('region', { name: 'minutes.title' });
    return waitFor(() => {
        const element = [...region.querySelectorAll('div')].find(host => host.shadowRoot)?.shadowRoot?.firstElementChild;
        if (!element) throw new Error('The window shows no pages yet');
        return element;
    });
}
const paragraph = (within: Element, text: string) => [...within.querySelectorAll('p')].find(p => p.textContent === text);
// The list of the blocks is a list too, with numbers
const legend = () => screen.queryAllByRole('list').find(list => list.tagName === 'UL') ?? null;
/** The admin frames of the window. */
const frames = () => screen.getAllByText('Μόνο για διαχειριστές').map(label => label.parentElement!);
const blockList = () => screen.queryByRole('navigation', { name: 'blocksLabel' });

describe('MinutesPreviewDialog', () => {
    // G1, G2: the window shows the file of the export, so the document template of the body decides its blocks.
    it('shows a city admin the file that the export saves, with no debug control and no second save button', async () => {
        renderDialog(false);

        expect(await pages()).toHaveTextContent('Πρώτος λόγος');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(MINUTES_URL);
        expect(mockRenderAsync.mock.calls[0][0]).toBeInstanceOf(Blob);
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.queryByText('Μόνο για διαχειριστές')).not.toBeInTheDocument();
        expect(legend()).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'download' })).not.toBeInTheDocument();
    });

    // #1131, G3: the list of the blocks is for a superadmin only.
    it('shows a city admin no list of the blocks, and asks the server for no names', async () => {
        renderDialog(false);
        await pages();

        expect(blockList()).not.toBeInTheDocument();
        expect(mockGetBlockLabels).not.toHaveBeenCalled();
    });

    it('asks for nothing while it is closed, and asks again each time it opens', async () => {
        const { rerender } = renderDialog(false, false);
        expect(fetchMock).not.toHaveBeenCalled();

        rerender(<MinutesPreviewDialog open onOpenChange={() => {}} isSuperAdmin={false} />);
        await pages();
        rerender(<MinutesPreviewDialog open={false} onOpenChange={() => {}} isSuperAdmin={false} />);
        rerender(<MinutesPreviewDialog open onOpenChange={() => {}} isSuperAdmin={false} />);

        // The page changed what the minutes print in between: the window waits for the new file
        expect(screen.getByRole('status')).toHaveTextContent('rendering');
        await pages();
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    // G3
    describe('the classification of the transcript', () => {
        it('gives a superadmin the control inside the admin frame, and the marked file from the start', async () => {
            renderDialog(true);
            await pages();

            expect(fetchMock).toHaveBeenCalledWith(`${MINUTES_URL}?marks=classification,blocks`);
            const control = screen.getByLabelText('debugClassification');
            expect(frames().some(frame => frame.contains(control))).toBe(true);
            expect(legend()).not.toBeInTheDocument();
            expect((await pages()).querySelector('style')).toBeNull();
        });

        it('shows the legend and paints the marked speeches, with no second request, and takes both away again', async () => {
            renderDialog(true);
            const shown = await pages();

            fireEvent.click(screen.getByLabelText('debugClassification'));

            const items = within(legend()!).getAllByRole('listitem').map(item => item.textContent);
            // A class with no speech has no buttons, so its item is the label and the count alone
            expect(items).toEqual([expect.stringMatching(/^SUBJECT_DISCUSSION\(1\)/), expect.stringMatching(/^VOTE\(2\)/), 'PROCEDURAL_VOTE(0)', 'ATTENDANCE(0)', 'OTHER / null(0)', 'Cross-subject(0)']);
            expect(shown.querySelector('style')?.textContent).toContain('p:has([id^="cls_VOTE_"])');
            // The same pages: the reader keeps the place
            expect(await pages()).toBe(shown);
            expect(fetchMock).toHaveBeenCalledTimes(1);

            fireEvent.click(screen.getByLabelText('debugClassification'));
            expect(legend()).not.toBeInTheDocument();
            expect(shown.querySelector('style')).toBeNull();
        });

        it('goes from one speech of a class to the next, and around', async () => {
            renderDialog(true);
            const shown = await pages();
            fireEvent.click(screen.getByLabelText('debugClassification'));
            const next = screen.getByRole('button', { name: 'Next VOTE' });

            fireEvent.click(next);
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Πρώτη ψήφος'));
            expect(legend()).toHaveTextContent('VOTE(1/2)');
            fireEvent.click(next);
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Δεύτερη ψήφος'));
            fireEvent.click(next);
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Πρώτη ψήφος'));

            fireEvent.click(screen.getByRole('button', { name: 'Previous SUBJECT_DISCUSSION' }));
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Πρώτος λόγος'));
            expect(legend()).toHaveTextContent('SUBJECT_DISCUSSION(1/1)');
            expect(legend()).toHaveTextContent('VOTE(2)');
        });

        it('goes back from the first speech of a class to the last, and keeps no place of another class', async () => {
            renderDialog(true);
            const shown = await pages();
            fireEvent.click(screen.getByLabelText('debugClassification'));
            const previous = screen.getByRole('button', { name: 'Previous VOTE' });

            // No speech of the class is selected: one step back goes to the last speech
            fireEvent.click(previous);
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Δεύτερη ψήφος'));
            expect(legend()).toHaveTextContent('VOTE(2/2)');
            fireEvent.click(previous);
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Πρώτη ψήφος'));
            fireEvent.click(previous);
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Δεύτερη ψήφος'));

            // The place in VOTE (2/2) does not carry over to the other class, or back
            fireEvent.click(screen.getByRole('button', { name: 'Next SUBJECT_DISCUSSION' }));
            fireEvent.click(screen.getByRole('button', { name: 'Next VOTE' }));
            expect(scrollIntoView.mock.contexts.at(-1)).toBe(paragraph(shown, 'Πρώτη ψήφος'));
            expect(legend()).toHaveTextContent('VOTE(1/2)');
        });

        it('paints each class with its own colour', async () => {
            renderDialog(true);
            const shown = await pages();
            fireEvent.click(screen.getByLabelText('debugClassification'));

            const rules = shown.querySelector('style')!.textContent!.split('\n');
            expect(rules).toHaveLength(CLASSIFICATIONS.length);
            CLASSIFICATIONS.forEach(({ key, color }, index) => {
                expect(rules[index]).toContain(`[id^="cls_${key}_"]`);
                expect(rules[index]).toContain(color);
            });
            expect(new Set(CLASSIFICATIONS.map(({ color }) => color)).size).toBe(CLASSIFICATIONS.length);
        });
    });

    describe('the file of an earlier request', () => {
        const dialog = (open: boolean, isSuperAdmin = false) => <MinutesPreviewDialog open={open} onOpenChange={() => {}} isSuperAdmin={isSuperAdmin} />;
        const noAnswer = () => fetchMock.mockReturnValue(new Promise(() => {}));
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

        it('is not shown when the window opens again: the window waits for the server', async () => {
            const { rerender } = renderDialog(false);
            await pages();
            expect(mockRenderAsync).toHaveBeenCalledTimes(1);

            noAnswer();
            rerender(dialog(false));
            rerender(dialog(true));
            await settle();

            expect(screen.getByRole('status')).toHaveTextContent('rendering');
            // The window read no file a second time: the file of the first request is gone
            expect(mockRenderAsync).toHaveBeenCalledTimes(1);
        });

        it('is dropped when its answer comes after the person closed the window', async () => {
            let answer!: (response: unknown) => void;
            fetchMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
            const { rerender } = renderDialog(false);
            rerender(dialog(false));

            noAnswer();
            answer({ ...fileAnswer(), blob: async () => new Blob(['an old DOCX file']) });
            await settle();
            rerender(dialog(true));
            await settle();

            expect(screen.getByRole('status')).toHaveTextContent('rendering');
            expect(mockRenderAsync).not.toHaveBeenCalled();
        });

        it('has no legend left when the next file is not on the pages yet, and the legend counts the next file', async () => {
            const { rerender } = renderDialog(true);
            await pages();
            fireEvent.click(screen.getByLabelText('debugClassification'));
            expect(legend()).toHaveTextContent('VOTE(2)');

            let draw!: () => void;
            mockRenderAsync.mockImplementationOnce((_file, element) => new Promise<void>(resolve => {
                draw = () => { element.innerHTML = '<section><p><span id="cls_VOTE_0"></span>Μόνη ψήφος</p></section>'; resolve(); };
            }));
            rerender(dialog(false, true));
            rerender(dialog(true, true));
            await waitFor(() => expect(mockRenderAsync).toHaveBeenCalledTimes(2));

            // The control is still on, and the browser reads the second file: no pages, so no legend
            expect(screen.getByLabelText('debugClassification')).toBeChecked();
            expect(legend()).not.toBeInTheDocument();

            await act(async () => { draw(); });
            expect(legend()).toHaveTextContent('VOTE(1)');
            expect((await pages()).querySelector('style')?.textContent).toContain('p:has([id^="cls_VOTE_"])');
        });
    });

    it('shows no legend before the pages are there, when a superadmin turns the control on during the wait', async () => {
        let answer!: (response: unknown) => void;
        fetchMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
        renderDialog(true);

        fireEvent.click(await screen.findByLabelText('debugClassification'));
        expect(screen.getByRole('status')).toHaveTextContent('rendering');
        expect(legend()).not.toBeInTheDocument();

        await act(async () => { answer(fileAnswer()); });
        await pages();
        expect(legend()).toHaveTextContent('VOTE(2)');
    });

    // #1131, G3
    describe('the blocks of the document template of the body', () => {
        it('lists them for a superadmin inside the admin frame, in the order of the file and in the language of the page', async () => {
            renderDialog(true);
            await pages();

            const list = blockList()!;
            expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
                '1. Εξώφυλλο',
                '2. Σύνθεση και παρουσίεςblockAbsent',
                '3. Θέματα',
            ]);
            expect(frames().some(frame => frame.contains(list))).toBe(true);
        });

        // The file says which blocks its anchors are of. A template that changed
        // after the file cannot give the anchors the names of other blocks.
        it('names each anchor from the answer that brought the file', async () => {
            fetchMock.mockResolvedValue(fileAnswer(200, 'subjects,rollCall,minutesTitlePage'));
            renderDialog(true);
            await pages();

            expect(within(blockList()!).getAllByRole('listitem').map(item => item.textContent)).toEqual([
                '1. Θέματα',
                '2. Σύνθεση και παρουσίεςblockAbsent',
                '3. Εξώφυλλο',
            ]);
        });

        it('names a block that the platform has no more by its type', async () => {
            fetchMock.mockResolvedValue(fileAnswer(200, 'oldBlock'));
            renderDialog(true);
            await pages();

            expect(within(blockList()!).getAllByRole('listitem').map(item => item.textContent)).toEqual(['1. oldBlock']);
        });

        it('shows the start of a block when the person selects it, and offers no button for a block that prints nothing', async () => {
            renderDialog(true);
            const shown = await pages();

            fireEvent.click(within(blockList()!).getByRole('button', { name: '3. Θέματα' }));

            expect(scrollIntoView.mock.contexts.at(-1)).toBe(shown.querySelector('[id="_block_2"]'));
            expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start' });
            expect(within(blockList()!).getAllByRole('button')).toHaveLength(2);
        });

        it('shows the pages only when the names of the blocks are there', async () => {
            let give: (labels: Record<string, { el: string; en: string }>) => void = () => {};
            mockGetBlockLabels.mockReturnValue(new Promise(resolve => { give = resolve; }));
            renderDialog(true);

            await waitFor(() => expect(fetchMock).toHaveBeenCalled());
            expect(screen.getByRole('status')).toHaveTextContent('rendering');
            expect(blockList()).not.toBeInTheDocument();

            await act(async () => { give({ minutesTitlePage: { el: 'Τίτλος', en: 'Title' } }); });
            await pages();
            expect(within(blockList()!).getAllByRole('listitem').map(item => item.textContent)).toEqual(['1. Τίτλος', '2. rollCallblockAbsent', '3. subjects']);
        });

        it('says that the preview failed when the server gives no names, and asks again on a second try', async () => {
            mockGetBlockLabels.mockRejectedValueOnce(new Error('The server did not answer'));
            renderDialog(true);
            const retry = await screen.findByRole('button', { name: 'tryAgain' });
            expect(screen.getByRole('alert')).toHaveTextContent('minutes.previewError');

            await act(async () => { fireEvent.click(retry); });

            await pages();
            expect(blockList()).toBeInTheDocument();
        });
    });

    it('follows a link of the document to its bookmark inside the pages, and leaves the address of the page alone', async () => {
        renderDialog(false);
        const shown = await pages();

        const followed = fireEvent.click(shown.querySelector('a')!);

        // False: the window stopped the browser from changing the address
        expect(followed).toBe(false);
        expect(scrollIntoView.mock.contexts.at(-1)).toBe(shown.querySelector('#subject_s1'));
    });

    it('leaves a link to another site to the browser', async () => {
        renderDialog(false);
        const shown = await pages();
        shown.insertAdjacentHTML('beforeend', '<p><a href="https://example.org/nomos">Ο νόμος</a></p>');
        // This listener runs after the listener of the window. It reads what the window did, then stops jsdom from a navigation.
        let stopped: boolean | null = null;
        shown.addEventListener('click', event => { stopped = event.defaultPrevented; event.preventDefault(); });
        scrollIntoView.mockClear();

        fireEvent.click(shown.querySelector('a[href^="https"]')!);

        expect(stopped).toBe(false);
        expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it('says in its own words that the browser cannot show the file, and asks the server again on a new try', async () => {
        mockRenderAsync.mockRejectedValueOnce(new Error('Not a DOCX file'));
        renderDialog(false);

        expect(await screen.findByRole('alert')).toHaveTextContent('minutes.previewError');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tryAgain' })); });

        expect(await pages()).toHaveTextContent('Πρώτος λόγος');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    describe('when the server gives no file', () => {
        it('says so in the language of the page, and offers no second try after a refusal', async () => {
            serverAnswers(403);
            renderDialog(false);

            expect(await screen.findByRole('alert')).toHaveTextContent('minutes.previewError');
            expect(screen.queryByRole('button', { name: 'tryAgain' })).not.toBeInTheDocument();
        });

        it('asks again when the person tries again after a fault', async () => {
            serverAnswers(500);
            renderDialog(false);
            const retry = await screen.findByRole('button', { name: 'tryAgain' });

            serverAnswers(200);
            await act(async () => { fireEvent.click(retry); });

            expect(await pages()).toHaveTextContent('Πρώτος λόγος');
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });

        it('offers a second try when the network fails', async () => {
            fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
            renderDialog(false);

            expect(await screen.findByRole('alert')).toHaveTextContent('minutes.previewError');
            expect(screen.getByRole('button', { name: 'tryAgain' })).toBeInTheDocument();
        });
    });
});
