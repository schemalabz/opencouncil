"use server";

/**
 * The document templates (#1036, superadmin only). Every action gates on
 * withUserAuthorizedToEdit({}) before it reads anything: a Server Action is
 * posted by its id from any page, so the admin layout's guard does not cover
 * it. A write that the template page must explain to the person answers with
 * a value: the message of a thrown error does not reach the browser in
 * production.
 */

import { withUserAuthorizedToEdit } from "@/lib/auth";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/api/errors";
import {
    createDocumentTemplate,
    deleteDocumentTemplate,
    getMeetingDocumentTemplate,
    listDocumentTemplateOptions,
    listPreviewMeetings,
    updateDocumentTemplate,
} from "@/lib/db/documentTemplates";
import type { DocumentTemplateOption, PreviewMeeting } from "@/lib/db/types";
import type { Label } from "@/lib/documents/block";
import { blockCatalog } from "@/lib/documents/catalog";
import { documentTemplateInputSchema } from "@/lib/zod-schemas/documentTemplate";
import { entityIdSchema } from "@/lib/zod-schemas/user";

/** Why a write did not happen. `detail` is the sentence of the check, for `invalid` only. */
export type TemplateRefusalReason = 'invalid' | 'nameTaken' | 'inUse' | 'notFound';
export type TemplateRefusal = { ok: false; reason: TemplateRefusalReason; detail?: string };
export type TemplateWriteResult = { ok: true; id: string } | TemplateRefusal;

function refusalOf(error: unknown, conflict: 'nameTaken' | 'inUse'): TemplateRefusal {
    if (error instanceof BadRequestError) return { ok: false, reason: 'invalid', detail: error.message };
    if (error instanceof ConflictError) return { ok: false, reason: conflict };
    if (error instanceof NotFoundError) return { ok: false, reason: 'notFound' };
    throw error;
}

/** The templates that the body form offers for a send. */
export async function getDocumentTemplateOptions(): Promise<DocumentTemplateOption[]> {
    await withUserAuthorizedToEdit({});
    return listDocumentTemplateOptions();
}

/** Writes a new template (`id` null) or the whole of a stored one. */
export async function saveDocumentTemplate(id: string | null, input: unknown): Promise<TemplateWriteResult> {
    await withUserAuthorizedToEdit({});
    const template = documentTemplateInputSchema.safeParse(input);
    const storedId = entityIdSchema.nullable().safeParse(id);
    if (!template.success || !storedId.success) {
        return { ok: false, reason: 'invalid', detail: template.error?.issues.map(issue => issue.message).join('. ') };
    }
    try {
        const written = storedId.data
            ? await updateDocumentTemplate(storedId.data, template.data)
            : await createDocumentTemplate(template.data);
        return { ok: true, id: written.id };
    } catch (error) {
        return refusalOf(error, 'nameTaken');
    }
}

export async function removeDocumentTemplate(id: string): Promise<{ ok: true } | TemplateRefusal> {
    await withUserAuthorizedToEdit({});
    const storedId = entityIdSchema.safeParse(id);
    if (!storedId.success) return { ok: false, reason: 'invalid' };
    try {
        await deleteDocumentTemplate(storedId.data);
        return { ok: true };
    } catch (error) {
        return refusalOf(error, 'inUse');
    }
}

/** The meetings of a city that a preview can print. */
export async function getPreviewMeetings(cityId: string): Promise<PreviewMeeting[]> {
    await withUserAuthorizedToEdit({});
    const id = entityIdSchema.safeParse(cityId);
    return id.success ? listPreviewMeetings(id.data) : [];
}

/**
 * The names of the blocks of the minutes of a meeting, in the order of the
 * document template of its body. The minutes preview lists them (#1131).
 */
export async function getMinutesBlockLabels(cityId: string, meetingId: string): Promise<Label[]> {
    await withUserAuthorizedToEdit({});
    const city = entityIdSchema.safeParse(cityId);
    const meeting = entityIdSchema.safeParse(meetingId);
    if (!city.success || !meeting.success) return [];
    const template = await getMeetingDocumentTemplate(city.data, meeting.data, 'minutes');
    const catalog = blockCatalog();
    // A block that the platform has no more: its type is its name
    return template.blocks.map(({ type }) => catalog.find(entry => entry.type === type)?.label ?? { el: type, en: type });
}
