"use server";

import { revalidateTag } from "next/cache";
import { getCurrentUser, withRight } from "@/lib/auth";
import {
    addOutOfAgendaItem as addItem,
    clearItemEntry as clearItem,
    getMeetingEntry as getEntry,
    MeetingEntryError,
    removeOutOfAgendaItem as removeItem,
    saveItemEntry as saveItem,
    saveItemTitle as saveTitle,
    setDecisionsTableProtocolNumber as setProtocolNumber,
    setNoOutOfAgendaItems as setNoItems,
    saveAttendance as saveAll,
    type MeetingEntry,
    type MeetingEntryErrorCode,
} from "@/lib/db/meetingEntry";
import {
    attendanceEntrySchema,
    itemEntrySchema,
    itemTitleSchema,
    noOutOfAgendaItemsSchema,
    outOfAgendaTitleSchema,
    protocolNumberSchema,
    subjectIdSchema,
    type AttendanceEntry,
    type ItemEntry,
} from "@/lib/zod-schemas/meetingEntry";

/**
 * Browser-facing writes of the back office's entry of its Draft Minutes (issue
 * 1029), on the decisions page. Each gates on `records.edit` for the meeting, the
 * right that the page's other writes need, and parses its arguments. A refusal comes back
 * as a value: production Next hides the message of an error that a Server Action
 * throws.
 */

export type MeetingEntryResult<T = undefined> =
    | { ok: true; entry: MeetingEntry; value?: T }
    | { ok: false; code: MeetingEntryErrorCode };

/** An argument the schema refuses: a browser can send anything, and the page shows a refusal as a value. */
const INVALID = { ok: false, code: 'invalid' } as const satisfies MeetingEntryResult<never>;

/** Runs one write of a caller that the export has gated, and returns the entry as it now stands. */
async function run<T>(cityId: string, meetingId: string, write: (userId: string) => Promise<T>): Promise<MeetingEntryResult<T>> {
    const user = await getCurrentUser();
    if (!user) throw new Error("No session");
    try {
        const value = await write(user.id);
        revalidateTag(`city:${cityId}:meetings`, "max");
        // The office reads its own write: a new item or a changed title must be on
        // the page that refreshes right after, not one request later.
        revalidateTag(`city:${cityId}:meeting:${meetingId}`, { expire: 0 });
        return { ok: true, entry: await getEntry(cityId, meetingId), value };
    } catch (error) {
        if (error instanceof MeetingEntryError) return { ok: false, code: error.code };
        throw error;
    }
}

export async function getMeetingEntry(cityId: string, meetingId: string): Promise<MeetingEntry> {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    return getEntry(cityId, meetingId);
}

export async function saveAttendance(cityId: string, meetingId: string, attendance: AttendanceEntry) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = attendanceEntrySchema.safeParse(attendance);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, userId => saveAll(cityId, meetingId, userId, parsed.data));
}

export async function setDecisionsTableProtocolNumber(cityId: string, meetingId: string, protocolNumber: string) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = protocolNumberSchema.safeParse(protocolNumber);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, () => setProtocolNumber(cityId, meetingId, parsed.data));
}

export async function setNoOutOfAgendaItems(cityId: string, meetingId: string, value: boolean) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = noOutOfAgendaItemsSchema.safeParse(value);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, () => setNoItems(cityId, meetingId, parsed.data));
}

export async function addOutOfAgendaItem(cityId: string, meetingId: string, title: string) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = outOfAgendaTitleSchema.safeParse(title);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, async userId => (await addItem(cityId, meetingId, userId, parsed.data)).id);
}

export async function removeOutOfAgendaItem(cityId: string, meetingId: string, subjectId: string) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = subjectIdSchema.safeParse(subjectId);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, () => removeItem(cityId, meetingId, parsed.data));
}

export async function saveItemEntry(cityId: string, meetingId: string, entry: ItemEntry) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = itemEntrySchema.safeParse(entry);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, userId => saveItem(cityId, meetingId, userId, parsed.data));
}

export async function saveItemTitle(cityId: string, meetingId: string, subjectId: string, title: string) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const id = subjectIdSchema.safeParse(subjectId);
    const parsed = itemTitleSchema.safeParse(title);
    if (!id.success || !parsed.success) return INVALID;
    return run(cityId, meetingId, userId => saveTitle(cityId, meetingId, userId, id.data, parsed.data));
}

export async function clearItemEntry(cityId: string, meetingId: string, subjectId: string) {
    await withRight('records.edit', { cityId, councilMeetingId: meetingId });
    const parsed = subjectIdSchema.safeParse(subjectId);
    if (!parsed.success) return INVALID;
    return run(cityId, meetingId, userId => clearItem(cityId, meetingId, userId, parsed.data));
}
