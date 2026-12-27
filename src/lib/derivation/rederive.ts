import 'server-only';
import { getMeetingsOfBody } from '@/lib/db/derivationFacts';
import { getMeetingsOfSubjects } from '@/lib/db/subject';
import { revalidateAfterResponse } from '@/lib/cache/afterResponse';
import { deriveAndPersist, writeRefusal } from './persist';
import type { DerivationOutput } from './types';

/**
 * Derive a meeting again because a person or an assistant asked: the «Re-derive»
 * button of the decisions page, and the MCP tool. The pages of the city refresh
 * when rows were written. A refusal writes nothing, and the output says why
 * (`writeRefusal`). An error is thrown, so that the caller sees it.
 */
export async function rederiveMeetingOnRequest(cityId: string, meetingId: string): Promise<DerivationOutput> {
    const output = await deriveAndPersist(cityId, meetingId);
    if (!writeRefusal(output)) revalidateAfterResponse({ tags: [`city:${cityId}:meetings`] });
    return output;
}

/**
 * Re-derive a meeting after an edit of one of its readings has committed. A
 * failure is logged, not thrown: the edit stands, and the four tables
 * keep their last snapshot until the next derivation. Returns whether rows were
 * written. It refreshes no page: that is the task of the caller.
 */
export async function rederiveMeetingQuietly(cityId: string, meetingId: string): Promise<boolean> {
    try {
        return !writeRefusal(await deriveAndPersist(cityId, meetingId));
    } catch (error) {
        console.error(`Re-derive after an edit failed for ${cityId}/${meetingId}:`, error);
        return false;
    }
}

/** Re-derive each meeting the given subjects belong to, once per meeting. */
export async function rederiveMeetingsOfSubjects(subjectIds: string[]): Promise<void> {
    let meetings: { cityId: string; councilMeetingId: string }[];
    try {
        meetings = await getMeetingsOfSubjects(subjectIds);
    } catch (error) {
        console.error(`Re-derive after an edit failed to look up the meetings of ${subjectIds.join(', ')}:`, error);
        return;
    }
    for (const m of meetings) await rederiveMeetingQuietly(m.cityId, m.councilMeetingId);
}

/**
 * Re-derive every meeting of a body after a person confirms or starts its
 * conventions record: the derivation reads the conventions too. It reads no
 * page; the pages that the body's polls left unread wait for a manual poll.
 * The public pages of the city refresh one time, after the last meeting: a
 * refresh from the caller would run before the rows change.
 */
export async function rederiveMeetingsOfBody(administrativeBodyId: string): Promise<void> {
    let meetings: { cityId: string; id: string }[];
    try {
        meetings = await getMeetingsOfBody(administrativeBodyId);
    } catch (error) {
        console.error(`Re-derive after a conventions change failed to look up the meetings of body ${administrativeBodyId}:`, error);
        return;
    }
    const writtenCityIds = new Set<string>();
    for (const m of meetings) {
        if (await rederiveMeetingQuietly(m.cityId, m.id)) writtenCityIds.add(m.cityId);
    }
    if (writtenCityIds.size > 0) revalidateAfterResponse({ tags: [...writtenCityIds].map(cityId => `city:${cityId}:meetings`) });
}
