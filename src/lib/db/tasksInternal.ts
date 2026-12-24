// Server-only (NOT a "use server" action). getTaskStatusDirect and
// deleteTaskStatusDirect skip the user gate on purpose. Their callers settle
// access: deleteTaskStatus (db/tasks.ts), and the taskStatuses route: POST/PUT come from the task
// server with no session and carry an HMAC token, DELETE checks
// isUserAuthorizedToEdit before it deletes, and GET is public but redacts task
// bodies for non-editors. Keeping them off the Server Action surface is what
// prevents a client from invoking them directly to probe or delete task ids.
import "server-only";
import type { Prisma, TaskStatus } from '@prisma/client';
import prisma from "./prisma";
import { FINISHED_TASK_STATUSES, SUPERADMIN_TASK_TYPES, TASK_CONFIG } from '@/lib/tasks/types';
import { CLAIM_REPLAY_AFTER_MS } from '@/lib/tasks/resultStage';
import { MEDIA_FAILURE_RESPONSE_PREFIX } from '@/lib/tasks/taskResponse';
import { readMediaFailureResponse } from '@/lib/tasks/mediaMetadata';
import type { FixFromMinutesReport, FixFromMinutesResult, MediaFailure, ProcessAgendaResult, Subject } from '@/lib/apiTypes';

/** The meeting a task belongs to, as named by the callback route's path. */
export type TaskStatusScope = Pick<TaskStatus, 'cityId' | 'councilMeetingId'>;

/**
 * A task in another city or meeting matches nothing, so the route answers 404 and
 * does not reveal that the task exists. The fields are copied, not spread, so a
 * wider object cannot add filters to the query.
 */
function scopedTaskStatus(taskStatusId: string, scope: TaskStatusScope): Prisma.TaskStatusWhereInput {
    return { id: taskStatusId, cityId: scope.cityId, councilMeetingId: scope.councilMeetingId };
}

export async function getTaskStatusDirect(taskStatusId: string, scope: TaskStatusScope): Promise<TaskStatus | null> {
    return prisma.taskStatus.findFirst({ where: scopedTaskStatus(taskStatusId, scope) });
}

/**
 * Delete a task inside its tenant, if isTaskDeletable allows it. Returns the
 * number of rows removed: 0 means a concurrent delete removed the task, or the
 * task is running, or its result is being written.
 */
export async function deleteTaskStatusDirect(taskStatusId: string, scope: TaskStatusScope): Promise<number> {
    const { count } = await prisma.taskStatus.deleteMany({
        where: {
            ...scopedTaskStatus(taskStatusId, scope),
            // isTaskDeletable, as a query.
            OR: [
                { status: { in: FINISHED_TASK_STATUSES } },
                { responseBody: { not: null }, updatedAt: { lte: new Date(Date.now() - CLAIM_REPLAY_AFTER_MS) } },
            ],
        },
    });
    return count;
}

/**
 * Failure reasons of a meeting's most recent failed transcribes, newest first.
 *
 * Selects `failureReason` only. `responseBody` holds the whole result of a
 * transcribe, and `requestBody` holds up to 50 voiceprint embeddings. Reading
 * either would make this expensive.
 *
 * No user gate, for the same reason as getTaskStatusDirect: the caller is the
 * poll-livestreams cron, which runs with no session.
 */
export async function getRecentTranscribeFailureErrors(
    cityId: string,
    councilMeetingId: string,
    limit: number,
): Promise<string[]> {
    const rows = await prisma.taskStatus.findMany({
        where: { cityId, councilMeetingId, type: 'transcribe', status: 'failed' },
        select: { failureReason: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
    });

    return rows.map(row => row.failureReason ?? '');
}

const meetingTaskSelect = {
    id: true,
    type: true,
    status: true,
    stage: true,
    percentComplete: true,
    createdAt: true,
    updatedAt: true,
    version: true,
} satisfies Prisma.TaskStatusSelect;

export type MeetingTaskRow = Prisma.TaskStatusGetPayload<{ select: typeof meetingTaskSelect }> & {
    /** The failure reason of a failed task; null otherwise. */
    error: string | null;
    mediaFailure?: MediaFailure;
};

/**
 * The newest rows of each task type. A meeting that was reprocessed many
 * times, or polled for decisions on a schedule, holds far more rows than a
 * reader of its status needs.
 */
export const MEETING_TASKS_PER_TYPE = 5;

const MEETING_TASK_TYPES = Object.keys(TASK_CONFIG);
const NON_SUPERADMIN_TASK_TYPES = MEETING_TASK_TYPES.filter((type) => !(SUPERADMIN_TASK_TYPES as string[]).includes(type));

/**
 * The tasks of a meeting, newest first, capped per type, with the failure
 * reason of the failed ones. Success bodies are never read. Only failed transcribes
 * with a canonical failure envelope add structured recovery guidance.
 *
 * No user gate: the MCP server authorizes with a token before it calls this.
 * The caller says whether the reader is a superadmin: a superadmin-scope task
 * (a voiceprint) is left out for anyone else, as in getTasksForMeeting.
 */
export async function getTasksForMeetingDirect(cityId: string, councilMeetingId: string, reader: { superadmin: boolean }): Promise<MeetingTaskRow[]> {
    // One bounded, indexed read per type instead of the whole history: a
    // meeting polled for decisions on a schedule holds hundreds of rows.
    const perType = await Promise.all(
        (reader.superadmin ? MEETING_TASK_TYPES : NON_SUPERADMIN_TASK_TYPES).map(type => prisma.taskStatus.findMany({
            where: { cityId, councilMeetingId, type },
            select: meetingTaskSelect,
            orderBy: { createdAt: 'desc' },
            take: MEETING_TASKS_PER_TYPE,
        }))
    );
    const rows = perType.flat().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const failedIds = rows.filter(row => row.status === 'failed').map(row => row.id);
    const errors = failedIds.length === 0
        ? []
        : await prisma.taskStatus.findMany({
            where: { id: { in: failedIds } },
            select: { id: true, failureReason: true },
        });
    const errorById = new Map(errors.map(row => [row.id, row.failureReason]));

    const failedTranscribeIds = rows.filter(row => row.type === 'transcribe' && row.status === 'failed').map(row => row.id);
    // Only compact, canonical failure envelopes cross the wire; never successful results or failed imports.
    const failures = failedTranscribeIds.length === 0 ? [] : await prisma.taskStatus.findMany({
        where: {
            id: { in: failedTranscribeIds }, type: 'transcribe', status: 'failed',
            responseBody: { startsWith: MEDIA_FAILURE_RESPONSE_PREFIX },
        },
        select: { id: true, responseBody: true },
    });
    const failureById = new Map(failures.map(row => [row.id, readMediaFailureResponse(row.responseBody)]));
    return rows.map(row => ({ ...row, mediaFailure: failureById.get(row.id), error: errorById.get(row.id) ?? null }));
}

/**
 * The subjects of the newest succeeded processAgenda result for a meeting, by
 * createdAt. A replay of an older run writes its subjects again but leaves the
 * newer run as the newest one, so the two can differ until processAgenda runs
 * again.
 *
 * No user gate: the callers of getSummarizeRequestBody authorize first.
 * requestSummarize and batchRerunTask check the user, and the MCP admin tools
 * check a token before they call startMeetingTask.
 */
export async function getLatestProcessAgendaSubjects(cityId: string, councilMeetingId: string): Promise<Subject[]> {
    const task = await prisma.taskStatus.findFirst({
        where: { cityId, councilMeetingId, type: 'processAgenda', status: 'succeeded', responseBody: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { responseBody: true },
    });
    if (!task?.responseBody) return [];
    const result = JSON.parse(task.responseBody) as Partial<ProcessAgendaResult>;
    return Array.isArray(result.subjects) ? result.subjects : [];
}

/**
 * When each of the given task types last succeeded for a meeting. Only a
 * succeeded task counts: a claimed one is still writing its results, and its
 * callback decides about notifications itself once it succeeds.
 */
export async function getLastSucceededTaskTimes<T extends string>(
    cityId: string,
    councilMeetingId: string,
    types: readonly T[],
): Promise<Partial<Record<T, Date>>> {
    const rows = await prisma.taskStatus.groupBy({
        by: ['type'],
        where: { cityId, councilMeetingId, status: 'succeeded', type: { in: [...types] } },
        _max: { updatedAt: true },
    });
    const times: Partial<Record<T, Date>> = {};
    for (const row of rows) {
        if (row._max.updatedAt) times[row.type as T] = row._max.updatedAt;
    }
    return times;
}

/** Whether a task of the type succeeded for the meeting, in any version. */
export async function meetingHasSucceededTask(cityId: string, councilMeetingId: string, type: keyof typeof TASK_CONFIG): Promise<boolean> {
    const count = await prisma.taskStatus.count({ where: { cityId, councilMeetingId, type, status: 'succeeded' } });
    return count > 0;
}

/**
 * The task row of an agenda that was pasted as text (#829, lib/agendaText.ts):
 * a succeeded processAgenda task, so the task list, a re-run, the Notis view
 * and the release notifications see the agenda as they see the task's. The
 * request keeps the text; the response holds the subjects, in the shape a
 * re-run replays.
 */
export async function recordAgendaTextTask(cityId: string, councilMeetingId: string, agendaText: string, subjects: unknown[]): Promise<TaskStatus> {
    return prisma.taskStatus.create({
        data: {
            type: 'processAgenda',
            status: 'succeeded',
            requestBody: JSON.stringify({ source: 'agendaText', agendaText }),
            responseBody: JSON.stringify({ subjects }),
            councilMeeting: { connect: { cityId_id: { cityId, id: councilMeetingId } } },
        },
    });
}

/**
 * The report of a fixFromMinutes run, from its stored result: what the
 * minutes changed and where they disagree with the other methods. Null for
 * another task, a run without a result, or a payload that is not JSON.
 */
export async function getFixFromMinutesReport(taskId: string): Promise<FixFromMinutesReport | null> {
    const task = await prisma.taskStatus.findUnique({ where: { id: taskId }, select: { type: true, responseBody: true } });
    if (task?.type !== 'fixFromMinutes' || !task.responseBody) return null;
    try {
        return (JSON.parse(task.responseBody) as Partial<FixFromMinutesResult>).report ?? null;
    } catch {
        return null;
    }
}
