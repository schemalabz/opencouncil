/** @jest-environment node */
import { Prisma } from '@prisma/client';

const mockSettingFindFirst = jest.fn();
const mockSettingCount = jest.fn();
const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockFindUnique = jest.fn();
const mockDeleteMany = jest.fn();
const mockCityFindMany = jest.fn();
const mockMeetingFindMany = jest.fn();
jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: {
        documentSendSetting: {
            findFirst: (...a: unknown[]) => mockSettingFindFirst(...a),
            count: (...a: unknown[]) => mockSettingCount(...a),
        },
        city: { findMany: (...a: unknown[]) => mockCityFindMany(...a) },
        councilMeeting: { findMany: (...a: unknown[]) => mockMeetingFindMany(...a) },
        documentTemplate: {
            create: (...a: unknown[]) => mockCreate(...a),
            update: (...a: unknown[]) => mockUpdate(...a),
            findUnique: (...a: unknown[]) => mockFindUnique(...a),
            deleteMany: (...a: unknown[]) => mockDeleteMany(...a),
        },
    },
}));

import { BadRequestError, ConflictError, NotFoundError } from '@/lib/api/errors';
import { MINUTES_TEMPLATE, TRANSCRIPT_TEMPLATE } from '@/lib/documents/templates';
import {
    createDocumentTemplate,
    deleteDocumentTemplate,
    getMeetingDocumentTemplate,
    listPreviewCities,
    listPreviewMeetings,
    updateDocumentTemplate,
} from '../documentTemplates';

const committee = { name: 'Πρακτικά Επιτροπής', layout: 'plain' as const, blocks: [{ type: 'rollCall' }, { type: 'subjects' }] };

beforeEach(() => { jest.clearAllMocks(); });

describe('getMeetingDocumentTemplate', () => {
    it('gives a meeting the document of the kind when the send of its body holds no template', async () => {
        mockSettingFindFirst.mockResolvedValue(null);

        expect(await getMeetingDocumentTemplate('argos', 'm1', 'minutes')).toBe(MINUTES_TEMPLATE);
        expect(await getMeetingDocumentTemplate('argos', 'm1', 'transcript')).toBe(TRANSCRIPT_TEMPLATE);
    });

    it('gives a meeting the template that the send of its body holds for the kind', async () => {
        mockSettingFindFirst.mockResolvedValue({ template: committee });

        expect(await getMeetingDocumentTemplate('argos', 'm1', 'minutes')).toEqual(committee);
        // The send of the kind, of the body of this meeting of this city: a meeting id is unique only within its city
        expect(mockSettingFindFirst.mock.calls[0][0].where).toEqual({
            kind: 'minutes',
            templateId: { not: null },
            administrativeBody: { meetings: { some: { cityId: 'argos', id: 'm1' } } },
        });
    });
});

describe('the template writers', () => {
    it('refuse a template that cannot print, and write nothing', async () => {
        const broken = { ...committee, blocks: [{ type: 'subjectList' }, { type: 'signatures' }] };

        await expect(createDocumentTemplate(broken)).rejects.toBeInstanceOf(BadRequestError);
        await expect(updateDocumentTemplate('tpl-1', broken)).rejects.toThrow('the block "signatures" does not exist');
        expect(mockCreate).not.toHaveBeenCalled();
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('answer a second template with the same name as a conflict', async () => {
        mockCreate.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }));

        await expect(createDocumentTemplate(committee)).rejects.toBeInstanceOf(ConflictError);
    });

    it('write the whole template: the name, the layout and the blocks in their order', async () => {
        mockCreate.mockResolvedValue({ id: 'tpl-1' });
        mockFindUnique.mockResolvedValue({ id: 'tpl-1' });
        mockUpdate.mockResolvedValue({ id: 'tpl-1' });

        await createDocumentTemplate(committee);
        await updateDocumentTemplate('tpl-1', { ...committee, blocks: [...committee.blocks].reverse() });

        expect(mockCreate.mock.calls[0][0].data).toEqual(committee);
        expect(mockUpdate.mock.calls[0][0]).toMatchObject({ where: { id: 'tpl-1' }, data: { blocks: [{ type: 'subjects' }, { type: 'rollCall' }] } });
    });

    it('answer an update of a template that does not exist with not found', async () => {
        mockFindUnique.mockResolvedValue(null);

        await expect(updateDocumentTemplate('gone', committee)).rejects.toBeInstanceOf(NotFoundError);
    });
});

describe('deleteDocumentTemplate', () => {
    it('refuses a template that the send of a body carries', async () => {
        mockSettingCount.mockResolvedValue(1);

        await expect(deleteDocumentTemplate('tpl-1')).rejects.toBeInstanceOf(ConflictError);
        expect(mockDeleteMany).not.toHaveBeenCalled();
    });

    it('deletes a template that no send carries', async () => {
        mockSettingCount.mockResolvedValue(0);
        mockDeleteMany.mockResolvedValue({ count: 1 });

        await deleteDocumentTemplate('tpl-1');

        expect(mockDeleteMany).toHaveBeenCalledWith({ where: { id: 'tpl-1' } });
    });
});

describe('the meetings of a preview', () => {
    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date('2026-12-10T12:00:00Z'));
    });
    afterEach(() => { jest.useRealTimers(); });

    it('offers the cities with a meeting that took place', async () => {
        mockCityFindMany.mockResolvedValue([
            { id: 'athens', name: 'Αθήνα', status: 'pending' },
            { id: 'argos', name: 'Άργος', status: 'supported' },
            { id: 'patras', name: 'Πάτρα', status: 'demo' },
            { id: 'chania', name: 'Χανιά', status: 'supported' },
        ]);

        expect((await listPreviewCities()).map(city => city.id)).toEqual(['argos', 'chania', 'athens', 'patras']);
        expect(mockCityFindMany.mock.calls[0][0].orderBy).toEqual({ name: 'asc' });
        expect(mockCityFindMany.mock.calls[0][0].where)
            .toEqual({ councilMeetings: { some: { dateTime: { lte: new Date('2026-12-10T12:00:00Z') } } } });
    });

    it('offers the meetings of a city that took place, the newest first, each with its name', async () => {
        mockMeetingFindMany.mockResolvedValue([{
            id: 'dec9_2026', name: '12η Τακτική Συνεδρίαση', name_en: '12th Ordinary Meeting', kind: 'ordinary', urgent: false,
            sessionNumber: 12, dateTime: new Date('2026-12-09T16:00:00Z'),
            administrativeBody: { name: 'Δημοτικό Συμβούλιο', name_en: 'City Council' }, city: { timezone: 'Europe/Athens' },
        }]);

        const meetings = await listPreviewMeetings('chania');

        expect(meetings).toHaveLength(1);
        expect(meetings[0].id).toBe('dec9_2026');
        expect(meetings[0].label).toContain('2026');
        expect(mockMeetingFindMany.mock.calls[0][0]).toMatchObject({
            where: { cityId: 'chania', dateTime: { lte: new Date('2026-12-10T12:00:00Z') } },
            orderBy: { dateTime: 'desc' },
        });
    });
});
