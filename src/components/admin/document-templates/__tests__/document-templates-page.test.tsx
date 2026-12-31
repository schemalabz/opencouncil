import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import type { DocumentTemplateWithUses, PreviewCity } from '@/lib/db/types';
import { toast } from '@/hooks/use-toast';
import { blockAnchor, type BlockDescriptor } from '@/lib/documents/block';
import enAdmin from '../../../../../messages/en/admin.json';
import { DocumentTemplatesPage } from '../document-templates-page';

const mockSave = jest.fn();
const mockRemove = jest.fn();
jest.mock('@/lib/actions/documentTemplates', () => ({
    saveDocumentTemplate: (...args: unknown[]) => mockSave(...args),
    removeDocumentTemplate: (...args: unknown[]) => mockRemove(...args),
    getPreviewMeetings: (...args: unknown[]) => mockMeetings(...args),
}));
const mockMeetings = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }));
jest.mock('@/hooks/use-toast', () => ({ toast: jest.fn() }));
const mockRenderAsync = jest.fn();
jest.mock('docx-preview', () => ({ renderAsync: (...args: unknown[]) => mockRenderAsync(...args) }));
const mockDownloadFile = jest.fn();
jest.mock('@/lib/export/download', () => ({ downloadFile: (...args: unknown[]) => mockDownloadFile(...args) }));

const messages = { admin: enAdmin } as AbstractIntlMessages;

const CATALOG: BlockDescriptor[] = [
    { type: 'rollCall', label: { el: 'Παρόντες και απόντες', en: 'Roll call' }, description: { el: 'Ποιος ήταν παρών.', en: 'Who was present.' }, settings: {}, needs: [] },
    {
        type: 'subjectList',
        label: { el: 'Κατάλογος θεμάτων', en: 'Subject list' },
        description: { el: 'Ο πίνακας των θεμάτων.', en: 'The table of the subjects.' },
        settings: {
            form: {
                label: { el: 'Μορφή', en: 'Form' },
                options: [
                    { value: 'table', label: { el: 'Πίνακας με σελίδες', en: 'Table with pages' }, needs: ['subjects'] },
                    { value: 'list', label: { el: 'Απλή λίστα', en: 'Plain list' } },
                ],
            },
        },
        needs: [],
    },
    {
        type: 'subjects',
        label: { el: 'Θέματα', en: 'Subjects' },
        description: { el: 'Ένα κεφάλαιο για κάθε θέμα.', en: 'One section for each subject.' },
        settings: {
            votes: {
                label: { el: 'Ψηφοφορία', en: 'Votes' },
                options: [
                    { value: 'names', label: { el: 'Με ονόματα', en: 'With names' } },
                    { value: 'counts', label: { el: 'Με αριθμούς', en: 'With counts' } },
                ],
            },
        },
        needs: [],
    },
];

const BUILT_IN = [{
    kind: 'minutes' as const,
    template: { name: 'Πρακτικά', layout: 'book' as const, blocks: [{ type: 'rollCall' }, { type: 'subjectList' }, { type: 'subjects' }] },
}];

const STORED: DocumentTemplateWithUses = {
    id: 'tpl-1', name: 'Πρακτικά Επιτροπής', layout: 'plain', blocks: [{ type: 'rollCall' }, { type: 'subjects', settings: { votes: 'counts' } }],
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    sendSettings: [{ kind: 'minutes', enabled: true, administrativeBody: { id: 'b1', name: 'Δημοτική Επιτροπή', city: { id: 'chania', name: 'Χανιά' } } }],
};

beforeAll(() => {
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    Element.prototype.hasPointerCapture = jest.fn(() => false);
    Element.prototype.releasePointerCapture = jest.fn();
    Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
    jest.clearAllMocks();
    mockSave.mockResolvedValue({ ok: true, id: 'tpl-new' });
    mockMeetings.mockResolvedValue([]);
    printed.length = 0;
    // The reader of the file is the package. The mock puts one line where the package puts the pages.
    mockRenderAsync.mockImplementation(async (file: Blob, pages: HTMLElement) => {
        pages.textContent = `pages of file ${printed.indexOf(file) + 1}`;
    });
});

function renderPage(templates: DocumentTemplateWithUses[] = [], cities: PreviewCity[] = []) {
    return render(
        <NextIntlClientProvider locale="en" messages={messages} onError={() => undefined}>
            <DocumentTemplatesPage templates={templates} builtIn={BUILT_IN} catalog={CATALOG} cities={cities} />
        </NextIntlClientProvider>,
    );
}

async function choose(trigger: HTMLElement, option: string) {
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
}

/** The blocks of the document in the order of the print: each row names its block on its remove button. */
const blockNames = () => within(screen.getByRole('list', { name: '2. Blocks of the document' }))
    .getAllByRole('button', { name: /^Remove: / })
    .map(button => button.getAttribute('aria-label')?.replace('Remove: ', ''));
const add = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Add: ${name}` }));
const saveNew = () => fireEvent.click(screen.getByRole('button', { name: 'Save the new template' }));
const newFrom = (name: string) => fireEvent.click(screen.getByRole('button', { name: `New template from this one: ${name}` }));

/** The editor of a new template from «Πρακτικά», with the municipality and its one meeting selected for the test. */
async function editorWithMeeting() {
    mockMeetings.mockResolvedValue([{ id: 'nov9_2026', label: '9 Νοεμβρίου 2026' }]);
    renderPage([], [{ id: 'chania', name: 'Χανιά' }]);
    newFrom('Πρακτικά');
    await choose(screen.getByLabelText('Municipality'), 'Χανιά');
    await waitFor(() => expect(screen.getByLabelText('Meeting')).toHaveTextContent('9 Νοεμβρίου 2026'));
}
/** The files that the server printed in a test, in the order of the requests. */
const printed: Blob[] = [];
/** The server answers each request for a document with a new file. */
function serverPrints() {
    const fetchMock = jest.fn(async (_url: string, _init: { body: string }) => ({
        ok: true,
        blob: async () => {
            printed.push(new Blob(['a DOCX file']));
            return printed[printed.length - 1];
        },
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
}
const showDocument = () => fireEvent.click(screen.getByRole('button', { name: 'Show the document' }));
const documentWindow = () => screen.findByRole('dialog', { name: 'The test document' });
/** The pages in the window of the document. They are in a shadow root, before the style that the window adds. */
function pagesText() {
    const region = screen.getByRole('region', { name: 'The test document' });
    return [...region.querySelectorAll('div')].find(element => element.shadowRoot)?.shadowRoot?.firstElementChild?.textContent;
}

describe('the document templates page (#1036)', () => {
    // G7: create a template, add blocks, change a setting, save.
    it('creates a template from blocks of the list, with the setting that the person chose', async () => {
        renderPage();
        fireEvent.click(screen.getByRole('button', { name: 'New empty template' }));
        expect(screen.getByText('The document has no block yet. Add the first one from the available blocks below.')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Πρακτικά Επιτροπής' } });
        add('Roll call');
        add('Subjects');
        await choose(screen.getByLabelText('Votes'), 'With counts');
        saveNew();

        await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
        expect(mockSave).toHaveBeenCalledWith(null, {
            name: 'Πρακτικά Επιτροπής',
            layout: 'plain',
            blocks: [{ type: 'rollCall' }, { type: 'subjects', settings: { votes: 'counts' } }],
        });
        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    });

    // G4 and G8: a clone is a new template, so the save does not change its source.
    it('starts a new template from a default document, without one of its blocks', async () => {
        renderPage();
        newFrom('Πρακτικά');

        expect(screen.getByRole('heading', { name: 'New template' })).toBeInTheDocument();
        expect(screen.getByText('It starts with the blocks of the document «Πρακτικά». «Πρακτικά» does not change.')).toBeInTheDocument();
        expect(blockNames()).toEqual(['Roll call', 'Subject list', 'Subjects']);
        fireEvent.click(screen.getByRole('button', { name: 'Remove: Subject list' }));
        saveNew();

        await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
        expect(mockSave).toHaveBeenCalledWith(null, {
            name: 'Πρακτικά (copy)',
            layout: 'book',
            blocks: [{ type: 'rollCall' }, { type: 'subjects' }],
        });
    });

    it('starts a new template from a stored one, and writes the stored one by its id on an edit', async () => {
        renderPage([STORED]);
        newFrom('Πρακτικά Επιτροπής');
        saveNew();
        await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
        expect(mockSave.mock.calls[0][0]).toBeNull();
        expect(mockSave.mock.calls[0][1]).toMatchObject({ name: 'Πρακτικά Επιτροπής (copy)', blocks: STORED.blocks });

        fireEvent.click(await screen.findByRole('button', { name: 'Edit: Πρακτικά Επιτροπής' }));
        expect(screen.getByText(/Some bodies use this template already/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save the changes' }));
        await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(2));
        expect(mockSave.mock.calls[1]).toEqual(['tpl-1', { name: 'Πρακτικά Επιτροπής', layout: 'plain', blocks: STORED.blocks }]);
    });

    it('does not save a template that cannot print, and says why', async () => {
        renderPage();
        fireEvent.click(screen.getByRole('button', { name: 'New empty template' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Add one block or more.');

        fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Πρακτικά' } });
        // The list of the available blocks says it before the person adds the block
        expect(screen.getByText('It also needs the block «Subjects».')).toBeInTheDocument();
        add('Subject list');

        expect(screen.getByRole('alert')).toHaveTextContent('The block «Subject list» also needs the block «Subjects» in the same document.');
        expect(screen.getByRole('button', { name: 'Save the new template' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Show the document' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Download for Word (.docx)' })).toBeDisabled();
        expect(screen.getByText('First correct what step 4 names.')).toBeInTheDocument();

        // The plain list has no link to the subjects, so the need goes with the table
        await choose(screen.getByLabelText('Form'), 'Plain list');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save the new template' })).toBeEnabled();
    });

    it('offers a block one time: the document cannot hold a second copy', () => {
        renderPage();
        newFrom('Πρακτικά');

        expect(screen.getByRole('button', { name: 'Add: Subjects' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Remove: Subjects' }));
        expect(screen.getByRole('button', { name: 'Add: Subjects' })).toBeEnabled();
    });

    it('takes no change while the save is on its way, so the save holds each change of the person', async () => {
        let answer: (result: { ok: true; id: string }) => void = () => undefined;
        mockSave.mockReturnValue(new Promise(resolve => { answer = resolve; }));
        renderPage();
        newFrom('Πρακτικά');
        expect(screen.getByLabelText('Template name').closest('[inert]')).toBeNull();
        saveNew();

        await waitFor(() => expect(screen.getByLabelText('Template name').closest('[inert]')).not.toBeNull());
        expect(screen.getByRole('button', { name: 'Remove: Subjects' }).closest('[inert]')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Back to the templates' })).toBeDisabled();

        answer({ ok: true, id: 'tpl-new' });
        expect(await screen.findByRole('heading', { name: 'Document templates' })).toBeInTheDocument();
    });

    it('says that a save did not complete, and keeps the editor with its changes', async () => {
        mockSave.mockRejectedValue(new Error('Failed to fetch'));
        renderPage();
        newFrom('Πρακτικά');
        fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Πρακτικά Επιτροπής' } });
        saveNew();

        await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'The action did not complete. Try again.', variant: 'destructive' }));
        expect(screen.getByLabelText('Template name')).toHaveValue('Πρακτικά Επιτροπής');
        expect(screen.getByLabelText('Template name').closest('[inert]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Save the new template' })).toBeEnabled();
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it('says that the meetings or the test document did not come, and lets the person try again', async () => {
        const fetchMock = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
        global.fetch = fetchMock;
        mockMeetings.mockRejectedValueOnce(new Error('Failed to fetch'));
        renderPage([], [{ id: 'chania', name: 'Χανιά' }]);
        newFrom('Πρακτικά');

        await choose(screen.getByLabelText('Municipality'), 'Χανιά');
        expect(await screen.findByText('The meetings of the municipality did not load. Select the municipality again.')).toBeInTheDocument();
        expect(screen.getByLabelText('Municipality')).toHaveTextContent('Select a municipality');

        mockMeetings.mockResolvedValue([{ id: 'nov9_2026', label: '9 Νοεμβρίου 2026' }]);
        await choose(screen.getByLabelText('Municipality'), 'Χανιά');
        await waitFor(() => expect(screen.getByLabelText('Meeting')).toHaveTextContent('9 Νοεμβρίου 2026'));
        expect(screen.queryByText('The meetings of the municipality did not load. Select the municipality again.')).not.toBeInTheDocument();

        showDocument();
        const view = await documentWindow();
        expect(await within(view).findByText('The test document was not made. Try again.')).toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(within(view).getByRole('button', { name: 'Download for Word (.docx)' })).toBeDisabled();

        serverPrints();
        fireEvent.click(within(view).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(pagesText()).toBe('pages of file 1'));
    });

    // G3, G7: the person sees the document of a real meeting, and sees each change in a new view.
    it('shows the document of a meeting in a window, with each change of the template in the next view', async () => {
        const fetchMock = serverPrints();
        await editorWithMeeting();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        showDocument();
        const view = await documentWindow();
        await waitFor(() => expect(pagesText()).toBe('pages of file 1'));
        expect(view).toHaveTextContent('9 Νοεμβρίου 2026');
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
            template: { layout: 'book', blocks: [{ type: 'rollCall' }, { type: 'subjectList' }, { type: 'subjects' }] },
            cityId: 'chania',
            meetingId: 'nov9_2026',
        });

        fireEvent.click(within(view).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await choose(screen.getByLabelText('Votes'), 'With counts');
        showDocument();
        await waitFor(() => expect(pagesText()).toBe('pages of file 2'));
        expect(JSON.parse(fetchMock.mock.calls[1][1].body).template.blocks[2]).toEqual({ type: 'subjects', settings: { votes: 'counts' } });
        expect(mockDownloadFile).not.toHaveBeenCalled();
    });

    it('saves the file of the window, with no second request to the server', async () => {
        const fetchMock = serverPrints();
        await editorWithMeeting();
        fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Πρακτικά Επιτροπής' } });
        showDocument();
        const view = await documentWindow();
        await waitFor(() => expect(pagesText()).toBe('pages of file 1'));

        fireEvent.click(within(view).getByRole('button', { name: 'Download for Word (.docx)' }));
        expect(mockDownloadFile).toHaveBeenCalledWith(printed[0], 'Πρακτικά Επιτροπής - nov9_2026.docx');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // #1131 G1, G2: the window lists the blocks of the template, and a click on a block shows its start.
    it('lists the blocks of the template beside the pages, and shows the start of the block that the person selects', async () => {
        serverPrints();
        // The meeting has no subject list: the file holds an anchor for the first block and for the third
        mockRenderAsync.mockImplementation(async (_file: Blob, pages: HTMLElement) => {
            pages.innerHTML = `<p><span id="${blockAnchor(0)}"></span>The roll call</p><p><span id="${blockAnchor(2)}"></span>The subjects</p>`;
        });
        await editorWithMeeting();
        showDocument();
        const list = await within(await documentWindow()).findByRole('navigation', { name: 'Blocks of the document' });

        expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
            '1. Roll call',
            '2. Subject listNot in the document of this meeting',
            '3. Subjects',
        ]);
        // The block that printed nothing is text with the reason, not a button
        expect(within(list).getAllByRole('button').map(button => button.textContent)).toEqual(['1. Roll call', '3. Subjects']);

        const scroll = jest.mocked(Element.prototype.scrollIntoView);
        scroll.mockClear();
        fireEvent.click(within(list).getByRole('button', { name: '3. Subjects' }));
        expect(scroll.mock.contexts.map(element => (element as Element).id)).toEqual([blockAnchor(2)]);
        expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    });

    it('lists the blocks of the template as the person changed it', async () => {
        serverPrints();
        mockRenderAsync.mockImplementation(async (_file: Blob, pages: HTMLElement) => {
            pages.innerHTML = `<p><span id="${blockAnchor(1)}"></span>The subjects</p>`;
        });
        await editorWithMeeting();
        fireEvent.click(screen.getByRole('button', { name: 'Remove: Subject list' }));
        showDocument();
        const list = await within(await documentWindow()).findByRole('navigation', { name: 'Blocks of the document' });

        expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
            '1. Roll callNot in the document of this meeting',
            '2. Subjects',
        ]);
    });

    it('lists the blocks of the next document only when its pages show', async () => {
        serverPrints();
        mockRenderAsync.mockImplementationOnce(async (_file: Blob, pages: HTMLElement) => {
            pages.innerHTML = `<p><span id="${blockAnchor(0)}"></span>The roll call</p>`;
        });
        await editorWithMeeting();
        showDocument();
        const first = await documentWindow();
        await within(first).findByRole('button', { name: '1. Roll call' });
        fireEvent.click(within(first).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        // The next file reads slowly: the list must not show the places of the file before
        let show: () => void = () => undefined;
        mockRenderAsync.mockImplementationOnce((_file: Blob, pages: HTMLElement) => new Promise<void>(resolve => {
            show = () => {
                pages.innerHTML = `<p><span id="${blockAnchor(2)}"></span>The subjects</p>`;
                resolve();
            };
        }));
        showDocument();
        const second = await documentWindow();
        await waitFor(() => expect(mockRenderAsync).toHaveBeenCalledTimes(2));
        expect(within(second).queryByRole('navigation')).not.toBeInTheDocument();

        await act(async () => show());
        expect((await within(second).findAllByRole('button', { name: /^\d\. / })).map(button => button.textContent)).toEqual(['3. Subjects']);
    });

    it('lists no block while the window has no document', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'The meeting has no subject' }) });
        await editorWithMeeting();
        showDocument();
        const view = await documentWindow();
        expect(await within(view).findByText('The meeting has no subject')).toBeInTheDocument();

        expect(within(view).queryByRole('navigation')).not.toBeInTheDocument();
    });

    it('says that the file did not read, and reads the next file after a new try', async () => {
        serverPrints();
        await editorWithMeeting();
        mockRenderAsync.mockRejectedValueOnce(new Error('not a DOCX file'));
        showDocument();
        const view = await documentWindow();
        expect(await within(view).findByText('The test document was not made. Try again.')).toBeInTheDocument();
        // No pages, so nothing says which blocks the document holds
        expect(within(view).queryByRole('navigation')).not.toBeInTheDocument();

        fireEvent.click(within(view).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(pagesText()).toBe('pages of file 2'));
        expect(within(view).getByRole('navigation', { name: 'Blocks of the document' })).toBeInTheDocument();
    });

    it('does not open the window again when the answer comes after the person closed it', async () => {
        let answer: (response: { ok: boolean; blob: () => Promise<Blob> }) => void = () => undefined;
        global.fetch = jest.fn(() => new Promise(resolve => { answer = resolve; })) as unknown as typeof fetch;
        await editorWithMeeting();
        showDocument();
        const view = await documentWindow();
        expect(within(view).getByRole('status')).toHaveTextContent('Making the document…');

        fireEvent.click(within(view).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await act(async () => answer({ ok: true, blob: async () => new Blob(['a DOCX file']) }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mockRenderAsync).not.toHaveBeenCalled();
    });

    it('saves the document of the template as a file, with no window', async () => {
        serverPrints();
        await editorWithMeeting();
        fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Πρακτικά Επιτροπής' } });
        fireEvent.click(screen.getByRole('button', { name: 'Download for Word (.docx)' }));

        await waitFor(() => expect(mockDownloadFile).toHaveBeenCalledTimes(1));
        const [file, fileName] = mockDownloadFile.mock.calls[0];
        expect(file).toBe(printed[0]);
        expect(fileName).toBe('Πρακτικά Επιτροπής - nov9_2026.docx');
        expect(mockRenderAsync).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('shows the sentence of the server when the server refuses the template, in the window and for a download', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'The meeting has no subject' }) });
        await editorWithMeeting();
        showDocument();
        const view = await documentWindow();
        expect(await within(view).findByText('The meeting has no subject')).toBeInTheDocument();
        // The same request gets the same refusal: the window offers no second try
        expect(within(view).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
        expect(mockRenderAsync).not.toHaveBeenCalled();

        fireEvent.click(within(view).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: 'Download for Word (.docx)' }));
        expect(await screen.findByText('The meeting has no subject')).toBeInTheDocument();
        expect(mockDownloadFile).not.toHaveBeenCalled();
    });

    it('names a block that the platform has no more, and saves after its removal', async () => {
        renderPage([{ ...STORED, blocks: [{ type: 'rollCall' }, { type: 'signatures' }] }]);
        fireEvent.click(screen.getByRole('button', { name: 'Edit: Πρακτικά Επιτροπής' }));

        expect(screen.getByRole('alert')).toHaveTextContent('The block «signatures» does not exist any more.');
        fireEvent.click(screen.getByRole('button', { name: 'Remove: signatures' }));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save the changes' })).toBeEnabled();
    });

    it('shows the refusal of the server and keeps the editor open', async () => {
        mockSave.mockResolvedValue({ ok: false, reason: 'nameTaken' });
        renderPage();
        newFrom('Πρακτικά');
        saveNew();

        expect(await screen.findByText('Another template has this name. Give a different name.')).toBeInTheDocument();
        expect(screen.getByLabelText('Template name')).toHaveValue('Πρακτικά (copy)');
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it('names the bodies that use a template, and offers no delete for it', () => {
        renderPage([STORED, { ...STORED, id: 'tpl-2', name: 'Πρόχειρο', sendSettings: [] }]);

        expect(screen.getByText('Χανιά · Δημοτική Επιτροπή (Minutes)')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Delete: Πρακτικά Επιτροπής' })).toBeDisabled();
        expect(screen.getByText('You cannot delete it while a body uses it.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Delete: Πρόχειρο' })).toBeEnabled();
    });

    it('names the blocks of each document in the list, in the order of the print', () => {
        renderPage([STORED]);

        expect(screen.getByText('Roll call · Subject list · Subjects')).toBeInTheDocument();
        expect(screen.getByText('Roll call · Subjects')).toBeInTheDocument();
    });

    it('moves a block one position with the arrows, and asks before it drops changes that are not saved', () => {
        const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
        renderPage();
        newFrom('Πρακτικά');

        expect(screen.getByRole('button', { name: 'Move up one position: Roll call' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move down one position: Subjects' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Move up one position: Subjects' }));
        expect(blockNames()).toEqual(['Roll call', 'Subjects', 'Subject list']);

        fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }));
        expect(confirm).toHaveBeenCalledWith('Your changes are not saved. Close the template without saving?');
        expect(screen.getByRole('heading', { name: 'New template' })).toBeInTheDocument();

        confirm.mockReturnValue(true);
        fireEvent.click(screen.getByRole('button', { name: 'Back to the templates' }));
        expect(screen.getByRole('heading', { name: 'Document templates' })).toBeInTheDocument();
        confirm.mockRestore();
    });
});
