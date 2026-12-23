import "server-only";

import { getMeetingDocumentTemplate } from '@/lib/db/documentTemplates';
import { meetingContext } from '@/lib/documents/meetingContext';
import { renderDocument } from '@/lib/documents/render';
import type { MinutesData } from '@/lib/minutes/types';

/** The transcript DOCX of a meeting as a buffer: the transcript page export and the transcript email send the same bytes. */
export async function generateMeetingDocxBuffer(cityId: string, meetingId: string): Promise<Buffer> {
    const template = await getMeetingDocumentTemplate(cityId, meetingId, 'transcript');
    return renderDocument(template, meetingContext(cityId, meetingId));
}

/**
 * The minutes DOCX of a meeting as a buffer: the decisions page export and the minutes email send the same bytes.
 * `anchors` is for the preview of a superadmin only (`renderDocument`).
 */
export async function generateMinutesDocxBuffer(data: MinutesData, { anchors = false }: { anchors?: boolean } = {}): Promise<Buffer> {
    const { cityId, id: meetingId } = data.meeting;
    const template = await getMeetingDocumentTemplate(cityId, meetingId, 'minutes');
    return renderDocument(template, meetingContext(cityId, meetingId, { minutes: data }), { anchors });
}
