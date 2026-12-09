import "server-only";

import { meetingContext } from '@/lib/documents/meetingContext';
import { renderDocument } from '@/lib/documents/render';
import { MINUTES_TEMPLATE, TRANSCRIPT_TEMPLATE } from '@/lib/documents/templates';
import type { MinutesData } from '@/lib/minutes/types';

/** The transcript DOCX of a meeting as a buffer: the transcript page export and the transcript email send the same bytes. */
export async function generateMeetingDocxBuffer(cityId: string, meetingId: string): Promise<Buffer> {
    return renderDocument(TRANSCRIPT_TEMPLATE, meetingContext(cityId, meetingId));
}

/** The minutes DOCX of a meeting as a buffer: the decisions page export and the minutes email send the same bytes. */
export async function generateMinutesDocxBuffer(data: MinutesData): Promise<Buffer> {
    return renderDocument(MINUTES_TEMPLATE, meetingContext(data.meeting.cityId, data.meeting.id, { minutes: data }));
}
