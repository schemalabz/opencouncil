import "server-only";

import { getMeetingDocumentTemplate } from '@/lib/db/documentTemplates';
import { meetingContext } from '@/lib/documents/meetingContext';
import { renderDocument } from '@/lib/documents/render';
import type { DocumentTemplate } from '@/lib/documents/templates';
import type { MinutesData } from '@/lib/minutes/types';

/** The transcript DOCX of a meeting as a buffer: the transcript page export and the transcript email send the same bytes. */
export async function generateMeetingDocxBuffer(cityId: string, meetingId: string): Promise<Buffer> {
    const template = await getMeetingDocumentTemplate(cityId, meetingId, 'transcript');
    return renderDocument(template, meetingContext(cityId, meetingId));
}

/** The minutes DOCX of a meeting and the template that printed it, from one read of the template. */
async function renderMinutes(data: MinutesData, anchors: boolean): Promise<{ buffer: Buffer; template: DocumentTemplate }> {
    const { cityId, id: meetingId } = data.meeting;
    const template = await getMeetingDocumentTemplate(cityId, meetingId, 'minutes');
    return { template, buffer: await renderDocument(template, meetingContext(cityId, meetingId, { minutes: data }), { anchors }) };
}

/** The minutes DOCX of a meeting as a buffer: the decisions page export and the minutes email send the same bytes. */
export async function generateMinutesDocxBuffer(data: MinutesData): Promise<Buffer> {
    return (await renderMinutes(data, false)).buffer;
}

/**
 * The minutes DOCX with an anchor at the start of each block, for the preview
 * of a superadmin only (`renderDocument`). The anchor `_block_<index>` is of
 * the block `blockTypes[index]`: the types come from the read of the template
 * that printed the file, so a change of the template between two reads cannot
 * give the anchors the names of other blocks.
 */
export async function generateMinutesDocxWithAnchors(data: MinutesData): Promise<{ buffer: Buffer; blockTypes: string[] }> {
    const { buffer, template } = await renderMinutes(data, true);
    return { buffer, blockTypes: template.blocks.map(({ type }) => type) };
}
