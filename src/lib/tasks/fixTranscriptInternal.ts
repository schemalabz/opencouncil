/**
 * Core fixTranscript logic without auth checks: the request, and the handler of
 * the task server's result.
 *
 * NOT in a "use server" file — this must not be callable as a Server Action.
 * Only called from:
 *   - requestFixTranscript (after withRight), in ./fixTranscript
 *   - the transcribe result handler's auto-trigger, which runs on a task-server
 *     callback with no user session to authorize against
 */
import "server-only";
import { MEDIA_FAILURE_RESPONSE_PREFIX } from './taskResponse';
import prisma from '@/lib/db/prisma';
import { FixTranscriptResult } from '@/lib/apiTypes';
import { getFixTranscriptRequestBody } from '@/lib/db/utils';
import { startTask } from '@/lib/tasks/tasks';
import { applySpeakerHints } from './speakerHints';
import { startMinutesCorrectionIfDue } from './fixFromMinutesInternal';
import { applyMinutesCorrection } from '@/lib/db/minutesCorrections';

export const requestFixTranscriptInternal = async (councilMeetingId: string, cityId: string, options: { force?: boolean } = {}) => {
    const requestBody = await getFixTranscriptRequestBody(councilMeetingId, cityId);
    return startTask('fixTranscript', requestBody, councilMeetingId, cityId, options);
};

/**
 * A later transcribe, fixTranscript or fixFromMinutes run of the meeting has
 * succeeded since this task was requested. The result then describes a
 * transcript that is gone or has been corrected again: its text would put old
 * wording back, and its speaker hints name tags that no longer mean the same
 * thing.
 */
export async function isSupersededCorrection(taskId: string): Promise<boolean> {
    const task = await prisma.taskStatus.findUnique({
        where: { id: taskId },
        select: { cityId: true, councilMeetingId: true, createdAt: true },
    });
    if (!task) {
        throw new Error('Task not found');
    }
    // A later run supersedes this one as soon as its result has arrived: its
    // handler may still be writing, and the status flips to succeeded only
    // after that.
    const laterRun = await prisma.taskStatus.findFirst({
        where: {
            cityId: task.cityId,
            councilMeetingId: task.councilMeetingId,
            OR: [{ status: 'succeeded' }, { responseBody: { not: null }, NOT: { responseBody: { startsWith: MEDIA_FAILURE_RESPONSE_PREFIX } } }],
            type: { in: ['transcribe', 'fixTranscript', 'fixFromMinutes'] },
            createdAt: { gt: task.createdAt },
        },
        select: { id: true },
    });
    return laterRun !== null;
}

/**
 * Applies a fixTranscript result. It takes the task id and the result from its
 * caller and checks no session, so it lives here and not in a "use server" file:
 * only the task-server callback and the admin's reprocess, which authorize on
 * their own, may reach it.
 *
 * A superseded result is ignored whole, text and hints: reprocessing a stored
 * result can reach this with any old task of the meeting.
 *
 * A person's text wins over a correction, as in fixFromMinutes: a reviewer's
 * edit from before the result, or during the write, stays.
 */
export const handleFixTranscriptResult = async (taskId: string, result: FixTranscriptResult) => {
    if (await isSupersededCorrection(taskId)) {
        console.log(`fixTranscript result of task ${taskId} ignored: a later transcribe, fixTranscript or fixFromMinutes run supersedes it`);
        return;
    }

    const nonExistentIds: string[] = [];
    let written = 0;
    let keptForPerson = 0;

    for (const update of result.updateUtterances) {
        const outcome = await applyMinutesCorrection(taskId, update);
        if (outcome === 'written') written++;
        else if (outcome === 'keptForPerson') keptForPerson++;
        else nonExistentIds.push(update.utteranceId);
    }

    console.log(`Updated ${written} utterances (${keptForPerson} kept for a person's edit, ${nonExistentIds.length} not found)`);

    if (nonExistentIds.length > 0) {
        console.warn(`Warning: The following utterance IDs were not found: ${nonExistentIds.join(', ')}`);
    }

    // Absent when the task ran no speaker identification (an older task server,
    // or the pass failed): the hints of an earlier run then stay as they are.
    // The unlisted hints came with task version 4: a result without them is a
    // result that names no unlisted speaker.
    // The text corrections above are committed one by one, so a failure here
    // must not fail the task: it would report corrected text as a failed run.
    if (result.speakerHints) {
        try {
            await applySpeakerHints(taskId, result.speakerHints, result.unlistedSpeakerHints ?? []);
        } catch (error) {
            console.error(`Failed to apply speaker hints of task ${taskId}; the text corrections stand:`, error);
        }
    }

    // A meeting that has the municipality's minutes is corrected from them next
    // (#876): transcribe → fixTranscript → fixFromMinutes → summarize, with no
    // step for a person.
    await startMinutesCorrectionIfDue(taskId, 'fixTranscript');
};
