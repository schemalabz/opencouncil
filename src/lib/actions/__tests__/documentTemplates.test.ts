/** @jest-environment node */
const mockWithUserAuthorizedToEdit = jest.fn();
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: (...args: unknown[]) => mockWithUserAuthorizedToEdit(...args),
}));
const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();
const mockOptions = jest.fn();
const mockMeetings = jest.fn();
const mockMeetingTemplate = jest.fn();
jest.mock('@/lib/db/documentTemplates', () => ({
    createDocumentTemplate: (...args: unknown[]) => mockCreate(...args),
    updateDocumentTemplate: (...args: unknown[]) => mockUpdate(...args),
    deleteDocumentTemplate: (...args: unknown[]) => mockDelete(...args),
    listDocumentTemplateOptions: (...args: unknown[]) => mockOptions(...args),
    listPreviewMeetings: (...args: unknown[]) => mockMeetings(...args),
    getMeetingDocumentTemplate: (...args: unknown[]) => mockMeetingTemplate(...args),
}));

import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '@/lib/api/errors';
import { MINUTES_TEMPLATE } from '@/lib/documents/templates';
import { getDocumentTemplateOptions, getMinutesBlockLabels, getPreviewMeetings, removeDocumentTemplate, saveDocumentTemplate } from '../documentTemplates';

const committee = { name: 'Πρακτικά Επιτροπής', layout: 'plain', blocks: [{ type: 'rollCall' }, { type: 'subjects' }] };
const readsAndWrites = [mockCreate, mockUpdate, mockDelete, mockOptions, mockMeetings, mockMeetingTemplate];

beforeEach(() => {
    for (const m of [mockWithUserAuthorizedToEdit, ...readsAndWrites]) m.mockReset();
    mockWithUserAuthorizedToEdit.mockResolvedValue(true);
    mockCreate.mockResolvedValue({ id: 'tpl-new' });
    mockUpdate.mockResolvedValue({ id: 'tpl-1' });
});

// G4: only a superadmin reads or changes a template.
describe('the superadmin gate', () => {
    it.each([
        ['nobody signed in', new UnauthorizedError()],
        ['a city admin', new ForbiddenError('Not authorized')],
    ])('refuses %s before any read or write', async (_who, error) => {
        mockWithUserAuthorizedToEdit.mockRejectedValue(error);

        await expect(getDocumentTemplateOptions()).rejects.toBe(error);
        await expect(saveDocumentTemplate(null, committee)).rejects.toBe(error);
        await expect(saveDocumentTemplate('tpl-1', committee)).rejects.toBe(error);
        await expect(removeDocumentTemplate('tpl-1')).rejects.toBe(error);
        await expect(getPreviewMeetings('chania')).rejects.toBe(error);
        await expect(getMinutesBlockLabels('chania', 'dec10_2026')).rejects.toBe(error);
        expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({});
        for (const m of readsAndWrites) expect(m).not.toHaveBeenCalled();
    });
});

describe('saveDocumentTemplate', () => {
    it('writes a new template when it gets no id', async () => {
        expect(await saveDocumentTemplate(null, { ...committee, name: '  Πρακτικά Επιτροπής ' })).toEqual({ ok: true, id: 'tpl-new' });
        expect(mockCreate).toHaveBeenCalledWith(committee);
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('writes the whole of a stored template when it gets its id', async () => {
        expect(await saveDocumentTemplate('tpl-1', committee)).toEqual({ ok: true, id: 'tpl-1' });
        expect(mockUpdate).toHaveBeenCalledWith('tpl-1', committee);
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it.each([
        ['no block', { ...committee, blocks: [] }],
        ['a layout that does not exist', { ...committee, layout: 'landscape' }],
        ['a name of one character', { ...committee, name: 'Π' }],
        ['a setting that is not text', { ...committee, blocks: [{ type: 'subjects', settings: { voteDisplay: 3 } }] }],
    ])('answers invalid for %s, and writes nothing', async (_what, input) => {
        expect(await saveDocumentTemplate(null, input)).toMatchObject({ ok: false, reason: 'invalid' });
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it('answers with the sentence of the check for a template that cannot print', async () => {
        mockCreate.mockRejectedValue(new BadRequestError('Block 2: the block "signatures" does not exist'));

        expect(await saveDocumentTemplate(null, committee))
            .toEqual({ ok: false, reason: 'invalid', detail: 'Block 2: the block "signatures" does not exist' });
    });

    it('answers nameTaken when another template has the name', async () => {
        mockUpdate.mockRejectedValue(new ConflictError('A template has this name'));

        expect(await saveDocumentTemplate('tpl-1', committee)).toEqual({ ok: false, reason: 'nameTaken' });
    });

    it('answers notFound for a template that does not exist any more', async () => {
        mockUpdate.mockRejectedValue(new NotFoundError('Template not found'));

        expect(await saveDocumentTemplate('tpl-1', committee)).toEqual({ ok: false, reason: 'notFound' });
    });

    it('does not hide a fault of the database as a refusal', async () => {
        const fault = new Error('connection lost');
        mockCreate.mockRejectedValue(fault);

        await expect(saveDocumentTemplate(null, committee)).rejects.toBe(fault);
    });
});

describe('removeDocumentTemplate', () => {
    it('deletes a template', async () => {
        expect(await removeDocumentTemplate('tpl-1')).toEqual({ ok: true });
        expect(mockDelete).toHaveBeenCalledWith('tpl-1');
    });

    it('answers inUse when a send carries the template', async () => {
        mockDelete.mockRejectedValue(new ConflictError('A send uses this template'));

        expect(await removeDocumentTemplate('tpl-1')).toEqual({ ok: false, reason: 'inUse' });
    });

    it('answers notFound for a template that does not exist any more', async () => {
        mockDelete.mockRejectedValue(new NotFoundError('Template not found'));

        expect(await removeDocumentTemplate('tpl-1')).toEqual({ ok: false, reason: 'notFound' });
    });
});

describe('getPreviewMeetings', () => {
    it('gives the meetings of the city', async () => {
        mockMeetings.mockResolvedValue([{ id: 'dec10_2026', label: '12η Τακτική Συνεδρίαση' }]);

        expect(await getPreviewMeetings('chania')).toEqual([{ id: 'dec10_2026', label: '12η Τακτική Συνεδρίαση' }]);
        expect(mockMeetings).toHaveBeenCalledWith('chania');
    });

    it('gives nothing for no city, and reads nothing', async () => {
        expect(await getPreviewMeetings('')).toEqual([]);
        expect(mockMeetings).not.toHaveBeenCalled();
    });
});

// #1131, G3: the minutes preview lists the blocks of the template of the body.
describe('getMinutesBlockLabels', () => {
    it('names the blocks of the minutes template of the meeting, in the order of the template', async () => {
        mockMeetingTemplate.mockResolvedValue({ ...MINUTES_TEMPLATE, blocks: [{ type: 'subjects' }, { type: 'rollCall' }] });

        expect(await getMinutesBlockLabels('chania', 'dec10_2026')).toEqual([
            { el: 'Θέματα', en: 'Subjects' },
            { el: 'Σύνθεση και παρουσίες', en: 'Composition and roll call' },
        ]);
        expect(mockMeetingTemplate).toHaveBeenCalledWith('chania', 'dec10_2026', 'minutes');
    });

    it('names a block that the platform has no more by its type', async () => {
        mockMeetingTemplate.mockResolvedValue({ ...MINUTES_TEMPLATE, blocks: [{ type: 'oldBlock' }] });

        expect(await getMinutesBlockLabels('chania', 'dec10_2026')).toEqual([{ el: 'oldBlock', en: 'oldBlock' }]);
    });

    it('gives nothing for no meeting, and reads nothing', async () => {
        expect(await getMinutesBlockLabels('chania', '')).toEqual([]);
        expect(mockMeetingTemplate).not.toHaveBeenCalled();
    });
});
