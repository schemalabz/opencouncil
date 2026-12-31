"use server";

import * as z from "zod";
import { withRight } from "@/lib/auth";
import {
    requestPollDecisions as requestPoll,
    resolveCandidateConflict as resolveConflict,
    getPollingHistoryForMeeting as getPollingHistory,
    getLastPollTimeForMeeting as getLastPollTime,
    requestPollDecisionForSubject as requestPollForSubject,
    type PollStart,
    type SubjectPollStart,
} from "@/lib/tasks/pollDecisions";
import { personClient } from "@/lib/rate-limit/request";
import { getDecisionForSubject as getDecision } from "@/lib/db/decisions";

/**
 * Browser-facing decision polling. The orchestration module is server-only:
 * it exports the cron entry points and the task result handler too, which a
 * browser must not reach. Each wrapper here either gates on the caller's
 * rights or is public by design.
 */

/** An id as a browser sends it. Any other value would throw in the query, and a throw alerts the team. */
const idSchema = z.string().min(1).max(64);

/** requestPollDecisions gates on `records.edit` for the meeting, and on `admin` for the city for forceExtract. */
export async function requestPollDecisions(
    cityId: string,
    councilMeetingId: string,
    options?: { forceExtract?: boolean; lookupAdas?: string[] },
): Promise<PollStart> {
    return requestPoll(cityId, councilMeetingId, options);
}

/** resolveCandidateConflict gates on `records.edit` for the candidate's meeting, and for the holder's on a reassign. */
export async function resolveCandidateConflict(candidateId: string, resolution: 'reassign' | 'dismiss') {
    return resolveConflict(candidateId, resolution);
}

/** The poll history of a meeting, for the people who administer it. */
export async function getPollingHistoryForMeeting(cityId: string, councilMeetingId: string) {
    await withRight('records.read', { cityId, councilMeetingId });
    return getPollingHistory(cityId, councilMeetingId);
}

/** Public by design: the subject page shows every reader when a meeting was last searched. */
export async function getLastPollTimeForMeeting(meetingId: string, cityId: string): Promise<string | null> {
    if (!idSchema.safeParse(meetingId).success || !idSchema.safeParse(cityId).success) return null;
    return getLastPollTime(meetingId, cityId);
}

/**
 * Public by design: any reader may ask for a search of one subject. A poll
 * is a job on the task server, so the button is for a person: a program is
 * refused here, before any query. The core function checks that the caller
 * may see the subject, and runs one poll per meeting at a time. It counts a
 * job start against the cap of the client and the budget of the day.
 */
export async function requestPollDecisionForSubject(subjectId: string): Promise<SubjectPollStart> {
    if (!idSchema.safeParse(subjectId).success) return { status: 'refused' };
    const person = await personClient();
    if (!person.ok) return { status: 'refused' };
    return requestPollForSubject(subjectId, person.client);
}

/** Public by design: the decision of a subject is public data. */
export async function getDecisionForSubject(subjectId: string) {
    if (!idSchema.safeParse(subjectId).success) return null;
    return getDecision(subjectId);
}
