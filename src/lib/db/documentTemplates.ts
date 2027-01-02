// The document templates (#1036): a document as a list of blocks, which a
// superadmin writes and a send of any body carries. Callers authorize: the
// actions in src/lib/actions/documentTemplates.ts and the preview route gate
// on a superadmin, and the document functions run for whoever may read the
// document. Keep these functions off the Server Action surface.
import "server-only";
import { supportedFirst } from './cityListing';
import { DocumentKind, Prisma } from '@prisma/client';
import prisma from './prisma';
import { BadRequestError, ConflictError, NotFoundError } from '@/lib/api/errors';
import { templateProblems } from '@/lib/documents/catalog';
import { templateOf, type DocumentTemplate } from '@/lib/documents/templates';
import { meetingLabelInCity } from '@/lib/meetingName';
import type { DocumentTemplateInput } from '@/lib/zod-schemas/documentTemplate';
import {
    documentTemplateListSelect,
    documentTemplateOptionSelect,
    previewCitySelect,
    previewMeetingSelect,
    storedTemplateSelect,
    type DocumentTemplateOption,
    type DocumentTemplateWithUses,
    type PreviewCity,
    type PreviewMeeting,
} from './types/documentTemplate';

/**
 * The document of one kind for a meeting: the template that the send setting
 * of its body holds, or the document of the kind. The export of a page and
 * the email of a send both read it here, so they carry the same document.
 */
export async function getMeetingDocumentTemplate(cityId: string, meetingId: string, kind: DocumentKind): Promise<DocumentTemplate> {
    const setting = await prisma.documentSendSetting.findFirst({
        where: { kind, templateId: { not: null }, administrativeBody: { meetings: { some: { cityId, id: meetingId } } } },
        select: { template: { select: storedTemplateSelect } },
    });
    return templateOf(kind, setting?.template);
}

/** Every template with the sends that carry it, by name. */
export async function listDocumentTemplates(): Promise<DocumentTemplateWithUses[]> {
    const rows = await prisma.documentTemplate.findMany({ select: documentTemplateListSelect, orderBy: { name: 'asc' } });
    return rows.map(({ name, layout, blocks, ...row }) => ({ ...row, ...templateOf('minutes', { name, layout, blocks }) }));
}

/** The templates as the body form offers them, by name. */
export async function listDocumentTemplateOptions(): Promise<DocumentTemplateOption[]> {
    return prisma.documentTemplate.findMany({ select: documentTemplateOptionSelect, orderBy: { name: 'asc' } });
}

/** Refuses a template that cannot print: a block that does not exist, a value that is not an option, a block without the block it needs. */
function withPrintableBlocks(input: DocumentTemplateInput): void {
    const problems = templateProblems(input);
    if (problems.length > 0) throw new BadRequestError(problems.join('. '));
}

/** A second template with the name of another is a conflict, not a fault. */
async function withUniqueName<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await write();
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new ConflictError('A template with this name exists already');
        }
        throw error;
    }
}

export async function createDocumentTemplate(input: DocumentTemplateInput): Promise<{ id: string }> {
    withPrintableBlocks(input);
    return withUniqueName(() => prisma.documentTemplate.create({ data: input, select: { id: true } }));
}

/** Writes the whole template. Each send that carries it prints the new blocks from its next document on. */
export async function updateDocumentTemplate(id: string, input: DocumentTemplateInput): Promise<{ id: string }> {
    withPrintableBlocks(input);
    const existing = await prisma.documentTemplate.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError('Document template not found');
    return withUniqueName(() => prisma.documentTemplate.update({ where: { id }, data: input, select: { id: true } }));
}

/** Deletes a template that no send carries. The foreign key refuses the delete too (onDelete: Restrict). */
export async function deleteDocumentTemplate(id: string): Promise<void> {
    const uses = await prisma.documentSendSetting.count({ where: { templateId: id } });
    if (uses > 0) throw new ConflictError('A body uses this template. Give its send another template first.');
    const { count } = await prisma.documentTemplate.deleteMany({ where: { id } });
    if (count === 0) throw new NotFoundError('Document template not found');
}

/** The cities with a meeting that took place, supported cities first: the cities that a preview can print for. */
export async function listPreviewCities(): Promise<PreviewCity[]> {
    const cities = await prisma.city.findMany({
        where: { councilMeetings: { some: { dateTime: { lte: new Date() } } } },
        select: { ...previewCitySelect, status: true },
        orderBy: { name: 'asc' },
    });
    return supportedFirst(cities);
}

/** How many meetings of a city the template page offers for a preview. */
const PREVIEW_MEETINGS = 50;

/** The newest meetings of a city that took place, for the preview of a template. The label is in Greek, as the head of a document is (headOfMeeting). */
export async function listPreviewMeetings(cityId: string): Promise<PreviewMeeting[]> {
    const meetings = await prisma.councilMeeting.findMany({
        where: { cityId, dateTime: { lte: new Date() } },
        select: previewMeetingSelect,
        orderBy: { dateTime: 'desc' },
        take: PREVIEW_MEETINGS,
    });
    return meetings.map(meeting => ({ id: meeting.id, label: meetingLabelInCity(meeting, 'el') }));
}
