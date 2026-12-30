// Server-only, not a "use server" module: that directive published all eight
// exports as Server Actions, handleTaskUpdate among them — the body of the
// task-server callback, which the taskStatuses route protects with a callback
// token. Only processTaskResponse is browser-called, through lib/actions/tasks.ts.
import "server-only";

import { TaskUpdate } from '../apiTypes';
import { parseMediaFailure, parseMediaSource, sanitizeMediaErrorText, encodeMediaFailureResponse, hasReplayableTaskResponse, MEDIA_FAILURE_RESPONSE_PREFIX } from './mediaMetadata';
import prisma from '@/lib/db/prisma';
import { lockKey } from '@/lib/db/advisoryLock';
import { FINISHED_TASK_STATUSES, MeetingTaskType, TASK_CONFIG, TaskAlreadyExistsError, TaskBlockedReason, getDiscordAlertMode, isTaskFinished, taskRight, taskScope, type TaskConfig } from '@/lib/tasks/types';
import { PipelineBusyError } from '@/lib/tasks/types';
import { findConflictingTask } from './pipelineRules';
import { withRight } from '../auth';
import { env } from '@/env.mjs';
import { sendTaskAdminAlert } from '@/lib/discord';
import { Prisma, Realm, TaskStatus } from '@prisma/client';
import { revalidateTag } from 'next/cache';
import { taskHandlers, taskTerminalHooks } from './registry';
import { mintCallbackToken } from './callbackToken';
import { errorDetail, errorMessage } from '@/lib/utils/errors';
import { meetingNameSelect } from '@/lib/db/types';
import { meetingLabelInCity } from '@/lib/meetingName';
import { notifySubscribersOfTask } from '@/lib/notifications/meetingNotifications';
import { isNewsPhase } from '@/lib/notifications/freshness';
import { pipelineRunsUnattended } from '@/lib/utils/youthCouncil';
import { CANCELLING_STAGE, CLAIM_REPLAY_AFTER_MS, NOT_CANCELLING_WHERE, RESULT_PERSISTING_STAGE, TASK_RUNNING_WHERE } from './resultStage';

export interface TaskIdempotencyResult {
    proceed: boolean;
    existingTask: TaskStatus | null;
    blockedReason?: TaskBlockedReason;
}

/**
 * Whether a task of this type may start on the meeting now.
 *
 * A task that is still running blocks a second one whatever `force` says:
 * two of them cost twice and their results collide. `force` lifts only the
 * block of a task that already succeeded, which is what a re-run is.
 *
 * `db` lets startTask run the read inside the transaction that holds the
 * meeting lock; the other callers only report, and read outside it.
 */
export async function checkTaskIdempotency(
    taskType: MeetingTaskType,
    cityId: string,
    councilMeetingId: string,
    options: { force?: boolean } = {},
    db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<TaskIdempotencyResult> {
    const runningTask = await db.taskStatus.findFirst({
        where: {
            councilMeetingId,
            cityId,
            type: taskType,
            status: { notIn: FINISHED_TASK_STATUSES },
        },
    });

    if (runningTask) {
        return { proceed: false, existingTask: runningTask, blockedReason: 'already_running' };
    }

    if (options.force) {
        return { proceed: true, existingTask: null };
    }

    const succeededTask = await db.taskStatus.findFirst({
        where: {
            councilMeetingId,
            cityId,
            type: taskType,
            status: 'succeeded',
        },
        orderBy: { createdAt: 'desc' },
    });

    if (succeededTask) {
        return { proceed: false, existingTask: succeededTask, blockedReason: 'already_succeeded' };
    }

    return { proceed: true, existingTask: null };
}

export interface TaskVersionsFilter {
    taskTypes: MeetingTaskType[];
    dateFrom?: Date;
    dateTo?: Date;
    cityIds?: string[];
    versionMin?: number;
    versionMax?: number;
}

const taskStatusWithMeetingInclude = {
    councilMeeting: {
        select: {
            ...meetingNameSelect,
            administrativeBody: { select: { ...meetingNameSelect.administrativeBody.select, type: true } },
            city: {
                select: {
                    name_en: true,
                    timezone: true,
                }
            }
        }
    }
} satisfies Prisma.TaskStatusInclude;

type TaskStatusWithMeeting = Prisma.TaskStatusGetPayload<{ include: typeof taskStatusWithMeetingInclude }>;

/**
 * The task of a callback, with the URL of the municipality's minutes. The URL
 * is private. It is not in the include above, because `startTask` returns that
 * task to its caller.
 */
const callbackTaskInclude = {
    councilMeeting: { select: { ...taskStatusWithMeetingInclude.councilMeeting.select, municipalMinutesUrl: true } },
} satisfies Prisma.TaskStatusInclude;

type CallbackTask = Prisma.TaskStatusGetPayload<{ include: typeof callbackTaskInclude }>;

/** The task fields that every task admin alert carries. */
function taskAlertTarget(task: TaskStatusWithMeeting) {
    return {
        taskType: task.type,
        cityName: task.councilMeeting.city.name_en,
        meetingName: meetingLabelInCity(task.councilMeeting, 'en'),
        taskId: task.id,
        cityId: task.cityId,
        meetingId: task.councilMeetingId,
    };
}

/**
 * The admin alert of a completed task. The review queue shows the operators a
 * meeting with a corrected transcript. A meeting that the queue leaves out has
 * only this alert to say that a person must start its summary. With the
 * municipality's minutes the summary starts by itself
 * (`startMinutesCorrectionIfDue`).
 */
function sendTaskCompletedAlert(task: CallbackTask): void {
    const { administrativeBody, municipalMinutesUrl } = task.councilMeeting;
    sendTaskAdminAlert({
        status: 'completed',
        ...taskAlertTarget(task),
        nextStepNeedsPerson: task.type === 'fixTranscript' && pipelineRunsUnattended(administrativeBody) && !municipalMinutesUrl,
    });
}

export const startTask = async (taskType: MeetingTaskType, requestBody: any, councilMeetingId: string, cityId: string, options: { force?: boolean; silent?: boolean } = {}) => {
    const config: TaskConfig = TASK_CONFIG[taskType];

    // Admission and the row that records it happen under one lock per
    // meeting, for every caller: the admin page, the cron, the auto-triggers
    // and the MCP tools. Two calls that arrive together then serialize here,
    // and the second one reads the row the first one committed. Checks
    // outside this transaction would let both pass and both pay.
    const newTask = await prisma.$transaction(async (tx) => {
        await lockKey(tx, `${cityId}:${councilMeetingId}`);

        // A step that would work on rows another running step is about to
        // replace is refused, force or not. The automatic fixTranscript after a
        // transcribe is not affected: findConflictingTask does not count a task
        // whose result has arrived, and the transcribe handler that starts the
        // fixTranscript runs after that arrival.
        const conflicting = await findConflictingTask(taskType, cityId, councilMeetingId, tx);
        if (conflicting) {
            throw new PipelineBusyError(taskType, conflicting.type as MeetingTaskType);
        }

        // One run at a time for every task that is one per meeting, and a
        // re-run after success needs force. processAgenda included: a run
        // that found no subjects still succeeded, and a caller that repeats
        // it without force pays for the same answer.
        if (!config.concurrentRuns) {
            const idempotency = await checkTaskIdempotency(taskType, cityId, councilMeetingId, options, tx);
            if (!idempotency.proceed) {
                // No default: a new blocked reason must fail here rather than reach the
                // reviewer relabelled as "already running"
                if (!idempotency.blockedReason) {
                    throw new Error(`checkTaskIdempotency blocked ${taskType} for ${cityId}/${councilMeetingId} without a reason`);
                }
                throw new TaskAlreadyExistsError(taskType, idempotency.blockedReason);
            }
        }

        return tx.taskStatus.create({
            data: {
                type: taskType,
                status: 'pending',
                requestBody: JSON.stringify(requestBody),
                councilMeeting: { connect: { cityId_id: { cityId, id: councilMeetingId } } }
            },
            include: taskStatusWithMeetingInclude
        });
    });

    // Prepare callback URL; the task server posts back to it verbatim, so the
    // token authenticates the callback without any task-server involvement
    const callbackUrl = `${env.NEXTAUTH_URL}/api/cities/${cityId}/meetings/${councilMeetingId}/taskStatuses/${newTask.id}?token=${mintCallbackToken(newTask.id)}`;
    // The token stays out of the log: whoever reads the log could forge the callback.
    console.log(`Callback URL: ${callbackUrl.split('?')[0]}`);

    // Add callback URL to request body
    const fullRequestBody = { ...requestBody, callbackUrl };

    // Call the backend API
    let response;
    let error;
    try {
        // The body stays out of the log: a transcribe body carries voiceprints. The
        // task row above stores the whole body.
        console.log(`Calling ${env.TASK_API_URL}/${taskType} (body keys: ${Object.keys(requestBody).join(', ')})`);
        response = await fetch(`${env.TASK_API_URL}/${taskType}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${env.TASK_API_KEY}`,
            },
            body: JSON.stringify(fullRequestBody),
        });
    } catch (err) {
        error = err;
        console.error('Error starting task:', error);
    }


    if (error || !response || !response.ok) {
        let reason = 'no response body';
        if (response) {
            console.log(`Status: ${response.status}`);
            const responseText = await response.text();
            try {
                const body = JSON.parse(responseText);
                reason = body.error || responseText;
            } catch (e) {
                reason = responseText;
            }
        } else if (error) {
            reason = errorMessage(error);
        }

        const fullError = `Failed to start task: ${response?.statusText} (${reason})`;

        // The call can fail after the task server took the task: a callback
        // that already ended the task, or brought its result, wins. So does a
        // cancel that a person asked for during the call.
        await endAsFailed(newTask, { failureReason: fullError });

        throw new Error(fullError);
    }

    // Update task with full request body including callback URL
    await prisma.taskStatus.update({
        where: { id: newTask.id },
        data: { requestBody: JSON.stringify(fullRequestBody) }
    });

    // Send Discord admin alert unless silent or alert mode is 'none'
    if (!options.silent && getDiscordAlertMode(taskType) !== 'none') {
        sendTaskAdminAlert({
            status: 'started',
            taskType: taskType,
            cityName: newTask.councilMeeting.city.name_en,
            meetingName: meetingLabelInCity(newTask.councilMeeting, 'en'),
            taskId: newTask.id,
            cityId: cityId,
            meetingId: councilMeetingId,
        });
    }

    return newTask;
}


/**
 * Record that a result handler threw. `responseBody` stays as it is: it holds the
 * task-server payload, which `processTaskResponse` replays once the handler is
 * fixed.
 */
async function recordProcessingFailure(taskId: string, error: unknown, version?: number) {
    await prisma.taskStatus.update({
        where: { id: taskId },
        data: { status: 'failed', failureReason: errorDetail(error), version },
    });
}

/** End a running task as cancelled. False: it was not running, or not in the state that `where` adds. */
async function endAsCancelled(taskId: string, version: number | undefined, where: Prisma.TaskStatusWhereInput = {}): Promise<boolean> {
    // The stage goes whatever the caller read: the cancelling stage can be
    // written between that read and this write.
    const { count } = await prisma.taskStatus.updateMany({
        where: { ...where, id: taskId, ...TASK_RUNNING_WHERE },
        data: { status: 'cancelled', stage: null, version },
    });
    return count > 0;
}

/**
 * End a task with a stored cancel as cancelled, and run its terminal hook.
 * `dropped` says in the log what the cancel won over. False: no cancel waits.
 * Call it after the write that refused the cancelling task, not before: a cancel
 * stored between the two would otherwise leave the task cancelling, with no
 * callback to come.
 */
async function endAcceptedCancel(task: Pick<TaskStatus, 'id' | 'type' | 'createdAt'>, version: number | undefined, dropped: string): Promise<boolean> {
    if (!await endAsCancelled(task.id, version, { stage: CANCELLING_STAGE })) return false;
    console.log(`Task ${task.id} ended as cancelled: ${dropped}`);
    await runTerminalHook(task);
    return true;
}

/**
 * End a running task as failed, or as cancelled when a cancel is stored: the
 * failure then goes to the log only. The caller of a 'failed' task sends its
 * alert and runs its terminal hook.
 */
async function endAsFailed(
    task: Pick<TaskStatus, 'id' | 'type' | 'createdAt'>,
    data: Pick<Prisma.TaskStatusUncheckedUpdateManyInput, 'responseBody'> & { failureReason: string | undefined; version?: number },
): Promise<'failed' | 'cancelled' | 'notRunning'> {
    const { count } = await prisma.taskStatus.updateMany({
        where: { id: task.id, ...TASK_RUNNING_WHERE, ...NOT_CANCELLING_WHERE },
        data: { status: 'failed', ...data },
    });
    if (count > 0) return 'failed';
    return await endAcceptedCancel(task, data.version, `its failure is dropped (${data.failureReason})`) ? 'cancelled' : 'notRunning';
}

/**
 * - 'accepted': the task server has nothing more to do. The callback was
 *   applied, or it is one that the app ignores, such as a duplicate.
 * - 'refusedCancelled': a success for a task that was already cancelled. Its
 *   result is not stored, so the task server must not count it as delivered.
 */
export type TaskUpdateOutcome = 'accepted' | 'refusedCancelled';

/**
 * A success callback that claimed nothing: a cancel was stored before it, so
 * the task ends as cancelled and the result is dropped; the task was already
 * cancelled, so the callback is refused; or it is a duplicate.
 */
async function settleUnclaimedSuccess(task: Pick<TaskStatus, 'id' | 'type' | 'createdAt'>, version: number | undefined): Promise<TaskUpdateOutcome> {
    if (await endAcceptedCancel(task, version, 'its result is dropped')) return 'accepted';
    // The caller read its row before the claim: the task can have been cancelled since.
    const current = await prisma.taskStatus.findUnique({ where: { id: task.id }, select: { status: true } });
    if (current?.status === 'cancelled') {
        console.warn(`Refusing success callback for task ${task.id}: it was already cancelled, and its result is not stored`);
        return 'refusedCancelled';
    }
    console.warn(`Ignoring duplicate success callback for task ${task.id}`);
    return 'accepted';
}

/** Call it after the write that ended the task, so that the hook sees the final status. */
async function runTerminalHook(task: Pick<TaskStatus, 'id' | 'type' | 'createdAt'>): Promise<void> {
    const terminalHook = taskTerminalHooks[task.type];
    if (!terminalHook) return;
    try {
        await terminalHook(task.id, task.createdAt);
    } catch (hookError) {
        console.error(`Error in terminal hook for task ${task.id}:`, hookError);
    }
}

export const handleTaskUpdate = async <T>(taskId: string, update: TaskUpdate<T>, processResult: (taskId: string, result: T, options?: { force?: boolean }) => Promise<void>, options?: { force?: boolean }): Promise<TaskUpdateOutcome> => {
    // Get task details for Discord admin alerts
    const task = await prisma.taskStatus.findUnique({
        where: { id: taskId },
        include: callbackTaskInclude
    });

    if (!task) {
        console.error(`Task ${taskId} not found`);
        return 'accepted';
    }

    // Check if generic Discord alerts should be sent for this task type
    const alertMode = getDiscordAlertMode(task.type);
    const sendGenericAlerts = alertMode !== 'none';

    const mediaError = task.type === 'transcribe' && update.error ? sanitizeMediaErrorText(update.error) : update.error;
    const mediaFailure = task.type === 'transcribe' ? parseMediaFailure(update.mediaFailure) : undefined;
    const mediaSource = task.type === 'transcribe' && update.result && typeof update.result === 'object' && 'source' in update.result
        ? parseMediaSource(update.result.source) : undefined;

    const successClaimWhere: Prisma.TaskStatusWhereInput = {
        id: taskId,
        // A person ended a cancelled task, and another run may have started since.
        status: { notIn: ['succeeded', 'cancelled'] },
        ...(task.type === 'transcribe' ? {
            OR: [
                { responseBody: null },
                { status: 'failed', responseBody: { startsWith: MEDIA_FAILURE_RESPONSE_PREFIX } },
            ],
        } : { responseBody: null }),
        // A stored cancel wins over a result that arrives after it.
        AND: NOT_CANCELLING_WHERE,
    };

    if (update.status === 'success' && update.result && typeof update.result === 'object'
        && '$opencouncilTaskResponse' in update.result) {
        throw new Error('Success payload uses a reserved task-response discriminator');
    }

    if (update.status === 'success') {
        // The task server retries a callback that times out, while the first
        // request is still processing. A second run of the result handler is
        // not safe (summarize replaces the non-agenda subjects), so only the
        // first success callback for a task proceeds.
        //
        // A null body or a canonical source-failure envelope accepts the first
        // success callback. The task remains pending until the
        // handler has written the results, because `succeeded` is read from
        // outside as "the results are there". Notis fans a meeting out to its
        // readers on that status; when the flip came before the handler, it
        // built the brief of the 8/10 Athens council from 63 agenda subjects
        // with no discussion time and none of the 20 non-agenda subjects.
        if (!update.result) {
            // Nothing to write: the status is the whole claim. A task whose
            // payload already arrived is being written; a stray result-less
            // success must not flip it early.
            const claimed = await prisma.taskStatus.updateMany({
                where: successClaimWhere,
                data: { status: 'succeeded', failureReason: null, version: update.version, ...(task.type === 'transcribe' && { responseBody: null }) }
            });
            if (claimed.count === 0) {
                return settleUnclaimedSuccess(task, update.version);
            }
            console.log(`No result for task ${taskId}`);

            // Task succeeded but has no result to process - still send completion admin alert
            if (sendGenericAlerts) {
                sendTaskCompletedAlert(task);
            }
        } else {
            const claimed = await prisma.taskStatus.updateMany({
                where: successClaimWhere,
                data: {
                    // A recovered failure is running again until its result handler finishes.
                    status: 'pending',
                    responseBody: JSON.stringify(task.type === 'transcribe' && typeof update.result === 'object'
                        ? { ...update.result, source: mediaSource } : update.result),
                    stage: RESULT_PERSISTING_STAGE,
                    failureReason: null,
                    version: update.version,
                }
            });
            if (claimed.count === 0) {
                return settleUnclaimedSuccess(task, update.version);
            }

            let written = false;
            try {
                await processResult(taskId, update.result, options);
                written = true;
            } catch (error) {
                console.error(`Error processing result for task ${taskId}:`, error);
                await recordProcessingFailure(taskId, error, update.version);

                // Send Discord admin alert for processing failure
                if (sendGenericAlerts) {
                    sendTaskAdminAlert({ status: 'failed', ...taskAlertTarget(task), error: errorMessage(error) });
                }
            }

            if (written) {
                // The results are written: only now does the task read as
                // succeeded. The stage goes back to the task server's last
                // report, which is what the row showed before the claim. A
                // failure of this write is not a failure of the handler: the
                // rows are there, so it is logged, and the alert and the cache
                // revalidation still run.
                let flipped = false;
                try {
                    await prisma.taskStatus.updateMany({
                        where: { id: taskId },
                        data: { status: 'succeeded', stage: task.stage }
                    });
                    flipped = true;
                } catch (flipError) {
                    console.error(`Error marking task ${taskId} succeeded after its results were written:`, flipError);
                }
                if (flipped) await notifyIfNews(task);

                // Send Discord admin alert for successful completion AFTER processing succeeds
                if (alertMode === 'all') {
                    sendTaskCompletedAlert(task);
                }

                // Revalidate cache only for successful tasks that affect meeting data
                if (task.cityId && shouldRevalidateForTaskType(task.type as MeetingTaskType)) {
                    try {
                        revalidateTag(`city:${task.cityId}:meetings`, 'max');
                    } catch (revalidateError) {
                        console.error(`Error revalidating cache for task ${taskId}:`, revalidateError);
                    }
                }
            }
        }
    } else if (update.status === 'error') {
        // A task whose result already arrived (a success payload in responseBody) is being
        // written by its handler; a late error callback does not fail it.
        const end = await endAsFailed(task, {
            failureReason: mediaError,
            version: update.version,
            ...(mediaFailure && { responseBody: encodeMediaFailureResponse(mediaFailure) }),
        });
        if (end === 'cancelled') return 'accepted';
        if (end === 'notRunning') {
            console.warn(
                task.responseBody != null
                    ? `Ignoring error callback for task ${taskId}: its result already arrived`
                    : `Ignoring error callback for task ${taskId}, which is already ${task.status}`,
            );
            return 'accepted';
        }

        // Send Discord admin alert for task failure
        if (sendGenericAlerts) {
            sendTaskAdminAlert({ status: 'failed', ...taskAlertTarget(task), error: mediaError });
        }
    } else if (update.status === 'cancelled') {
        // No alert: a person stopped the task. As with an error, a result that
        // already arrived wins.
        if (!await endAsCancelled(taskId, update.version)) {
            console.warn(`Ignoring cancelled callback for task ${taskId}: it ended, or its result arrived`);
            return 'accepted';
        }
    } else if (update.status === 'processing') {
        // Use updateMany with WHERE clause to atomically prevent overwriting
        // terminal states, or the claim of a result that already arrived.
        await prisma.taskStatus.updateMany({
            where: {
                id: taskId,
                ...TASK_RUNNING_WHERE,
                // A report sent before the cancel must not hide it.
                ...NOT_CANCELLING_WHERE,
            },
            data: { status: 'pending', stage: update.stage, percentComplete: update.progressPercent, version: update.version }
        });
    }

    if (update.status !== 'processing') await runTerminalHook(task);
    return 'accepted';
}

// Helper function to determine which task types should trigger cache revalidation
function shouldRevalidateForTaskType(taskType: MeetingTaskType): boolean {
    // Only revalidate for tasks that affect meeting data that would be displayed in lists
    const revalidationTaskTypes = [
        // The cached list previews read which tasks succeeded for the public
        // stage; without this the cards say "transcribing" until the summary.
        'transcribe',
        'summarize',
        'processAgenda',
        'pollDecisions',
    ];
    return revalidationTaskTypes.includes(taskType);
}

export const processTaskResponse = async (taskType: string, taskId: string, options?: { force?: boolean }) => {
    console.log(`Processing task response for task ${taskId} of type ${taskType}${options?.force ? ' (force mode)' : ''}`);
    const task = await prisma.taskStatus.findUnique({ where: { id: taskId } });
    if (!task) {
        throw new Error(`Task ${taskId} not found`);
    }

    // The caller supplies the task id, so the gate is what stops one city's
    // operator from replaying a result onto another city's meeting. The right
    // follows the stored type: a replay writes what the task wrote.
    await withRight(taskRight(task.type), taskScope(task));

    // The gate checked the stored type, so the handler must be that type's.
    // A body admin could otherwise name a city-only type and run its handler
    // on a task of their meeting.
    if (taskType !== task.type) {
        throw new Error(`Task ${taskId} is a ${task.type} task, not ${taskType}`);
    }
    const handler = taskHandlers[task.type];
    if (!handler) {
        throw new Error(`Unsupported task type: ${task.type}`);
    }

    // Only a task whose result arrived has anything to replay. The success
    // callback's claim writes responseBody, so a null here means the task
    // server never reported a result: a pending task can still receive its
    // callback, and a failed task without a payload has nothing to replay.
    // A pending task WITH a payload is a claim whose handler never finished
    // (the request was cut mid-write); the replay is how it finishes.
    if (!hasReplayableTaskResponse(task.responseBody)) {
        throw new Error(`Task ${taskId} has no result to replay (status ${task.status})`);
    }
    if (!isTaskFinished(task.status)) {
        const ageMs = Date.now() - task.updatedAt.getTime();
        if (ageMs < CLAIM_REPLAY_AFTER_MS) {
            throw new Error(
                `Task ${taskId} is still persisting its result (claimed ${Math.round(ageMs / 60_000)} min ago); ` +
                `replay it after ${CLAIM_REPLAY_AFTER_MS / 60_000} minutes if it does not finish`,
            );
        }
    }

    // A row from before the failureReason column can hold failure text here
    // instead of a payload. Parse before the handler runs, so that a replay of
    // such a row does not record a parse error as the failure of the task.
    let payload: unknown;
    try {
        payload = JSON.parse(task.responseBody!);
    } catch {
        throw new Error(`Task ${taskId} has no result to replay: responseBody is not a task payload`);
    }

    // The handler runs on a succeeded task too (a forced re-run), but a
    // replay never demotes a succeeded task: both writes skip it. A failed
    // task, or a claim whose handler never finished, takes the replay's
    // outcome.
    try {
        await handler(taskId, payload, options);
    } catch (error) {
        await prisma.taskStatus.updateMany({
            where: { id: taskId, status: { not: 'succeeded' } },
            data: { status: 'failed', failureReason: errorDetail(error) },
        });
        throw error;
    }
    const { count } = await prisma.taskStatus.updateMany({
        where: { id: taskId, status: { not: 'succeeded' } },
        data: { status: 'succeeded', failureReason: null },
    });
    // A replay of a task that already read as succeeded is not news again.
    if (count > 0) await notifyIfNews(task);
}

/**
 * processAgenda and summarize tell the subscribers once the task reads as
 * succeeded, never from inside the handler: see notifySubscribersOfTask.
 * It never throws.
 */
async function notifyIfNews(task: { type: string; cityId: string; councilMeetingId: string }): Promise<void> {
    if (isNewsPhase(task.type)) await notifySubscribersOfTask(task.cityId, task.councilMeetingId, task.type);
}

// --- The task versions page -------------------------------------------------
// The /admin/tasks page is the guard of the four list functions below: it
// calls getAdminRealms first and passes the realms down (null: every realm).
// They are server-only, so no browser reaches them without the page.

/** The cities whose tasks the viewer sees: live cities of the realms. */
const taskCityWhere = (realms: Realm[] | null): Prisma.CityWhereInput => ({
    status: { not: 'pending' },
    ...(realms ? { realm: { in: realms } } : {}),
});

export const getHighestVersionsForTasks = async (taskTypes: MeetingTaskType[], realms: Realm[] | null): Promise<Record<string, number | null>> => {
    const tasks = await prisma.taskStatus.findMany({
        select: {
            type: true,
            version: true
        },
        where: { type: { in: taskTypes }, ...(realms ? { councilMeeting: { city: { realm: { in: realms } } } } : {}) },
        orderBy: { version: 'desc' },
    });

    const highestVersions: Record<string, number | null> = {};

    // Initialize all task types with null version
    taskTypes.forEach(type => {
        highestVersions[type] = null;
    });

    // Update with highest version found for each type
    tasks.forEach(task => {
        if (highestVersions[task.type] === null || (task.version !== null && task.version > (highestVersions[task.type] ?? 0))) {
            highestVersions[task.type] = task.version;
        }
    });

    return highestVersions;
}

export const getTaskVersionsForMeetings = async (filters: TaskVersionsFilter, realms: Realm[] | null): Promise<Record<string, any>[]> => {
    // Build meeting where clause
    const meetingWhere: Prisma.CouncilMeetingWhereInput = {
        city: taskCityWhere(realms),
    };

    if (filters.dateFrom || filters.dateTo) {
        meetingWhere.dateTime = {};
        if (filters.dateFrom) {
            meetingWhere.dateTime.gte = filters.dateFrom;
        }
        if (filters.dateTo) {
            meetingWhere.dateTime.lte = filters.dateTo;
        }
    }

    if (filters.cityIds && filters.cityIds.length > 0) {
        meetingWhere.cityId = { in: filters.cityIds };
    }

    // Fetch all succeeded tasks — version filtering happens in JS against the
    // latest succeeded task per type (by updatedAt), not any matching task
    const taskStatusWhere: Prisma.TaskStatusWhereInput = {
        type: { in: filters.taskTypes },
        status: "succeeded"
    };

    const meetings = await prisma.councilMeeting.findMany({
        select: {
            id: true,
            cityId: true,
            dateTime: true,
            taskStatuses: {
                where: taskStatusWhere,
                select: {
                    type: true,
                    version: true,
                    updatedAt: true
                },
                orderBy: {
                    updatedAt: 'desc'
                }
            }
        },
        where: meetingWhere,
        orderBy: { dateTime: 'desc' }
    });

    // For each meeting, pick the latest succeeded task per type (first in updatedAt desc order)
    const hasVersionFilter = filters.versionMin !== undefined || filters.versionMax !== undefined;
    const includeUnversioned = filters.versionMin === 0 || filters.versionMax === 0;

    const versionInRange = (version: number | null): boolean => {
        // null = unversioned, treated as below any numeric version
        if (version === null) return includeUnversioned;
        // For versioned tasks: 0 in the dropdown means "unversioned", not a numeric bound.
        // versionMin=0 → no lower bound on versioned tasks (unversioned is the floor)
        // versionMax=0 → upper bound is "unversioned only", so no versioned task can match
        if (filters.versionMax === 0) return false;
        if (filters.versionMin !== undefined && filters.versionMin > 0 && version < filters.versionMin) return false;
        if (filters.versionMax !== undefined && version > filters.versionMax) return false;
        return true;
    };

    return meetings
        .map(meeting => {
            const result: Record<string, any> = {
                cityId: meeting.cityId,
                meetingId: meeting.id,
                dateTime: meeting.dateTime
            };

            filters.taskTypes.forEach(taskType => {
                const latest = meeting.taskStatuses.find(t => t.type === taskType);
                // Distinguish "never ran" (no task found → null for display) from
                // "ran but unversioned" (task exists with version=null)
                result[taskType] = latest ? (latest.version ?? null) : null;
                result[`_has_${taskType}`] = !!latest;
            });

            return result;
        })
        .filter(meeting => {
            // Only show meetings where at least one selected task type has run
            const hasAnyTask = filters.taskTypes.some(taskType => meeting[`_has_${taskType}`]);
            if (!hasAnyTask) return false;

            if (!hasVersionFilter) return true;

            // Additionally filter by version range when active
            return filters.taskTypes.some(taskType => {
                if (!meeting[`_has_${taskType}`]) return false;
                return versionInRange(meeting[taskType] as number | null);
            });
        })
        .map(meeting => {
            // Strip internal flags before returning
            filters.taskTypes.forEach(taskType => {
                delete meeting[`_has_${taskType}`];
            });
            return meeting;
        });
};

export const getTaskVersionsGroupedByCity = async (filters: TaskVersionsFilter, realms: Realm[] | null): Promise<Record<string, any>> => {
    // Get all meetings with their task versions
    const meetingsWithVersions = await getTaskVersionsForMeetings(filters, realms);

    // Build city where clause
    const cityWhere: Prisma.CityWhereInput = taskCityWhere(realms);

    if (filters.cityIds && filters.cityIds.length > 0) {
        cityWhere.id = { in: filters.cityIds };
    }

    // Get city information
    const cities = await prisma.city.findMany({
        where: cityWhere,
        select: {
            id: true,
            name: true,
            name_en: true,
            realm: true,
        }
    });

    // Group by city
    const groupedByCity: Record<string, any> = {};

    // Initialize with empty arrays for each city
    cities.forEach(city => {
        groupedByCity[city.id] = {
            cityId: city.id,
            cityName: city.name,
            cityNameEn: city.name_en,
            realm: city.realm,
            meetings: [],
            meetingCount: 0
        };
    });

    // Add meetings to their respective cities
    meetingsWithVersions.forEach(meeting => {
        const cityId = meeting.cityId;
        if (groupedByCity[cityId]) {
            groupedByCity[cityId].meetings.push(meeting);
            groupedByCity[cityId].meetingCount++;
        }
    });

    return groupedByCity;
};

export const getAvailableCities = async (realms: Realm[] | null): Promise<{ id: string; name: string; name_en: string }[]> => {
    return prisma.city.findMany({
        where: taskCityWhere(realms),
        select: { id: true, name: true, name_en: true },
        orderBy: { name_en: 'asc' }
    });
};