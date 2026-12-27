import type { Prisma } from '@prisma/client';
import { FINISHED_TASK_STATUSES, isTaskFinished } from './types';

/**
 * The stage a task shows between the arrival of its result and the end of the
 * handler that writes it. The panel shows the stage of a pending task.
 */
export const RESULT_PERSISTING_STAGE = 'persisting results';

/**
 * How long a claim (a pending task with a payload) is left alone before a
 * replay may finish it. The handler may still be running: the claim write is
 * the row's last update until the flip, so a young claim is a live one.
 * Above the 10-minute transaction budget of the transcribe handler.
 */
export const CLAIM_REPLAY_AFTER_MS = 15 * 60_000;

/**
 * The stage of a task that a person asked to cancel, until the task ends. From
 * the moment it is stored, the cancel wins: a success callback, an error
 * callback and a failed start call all end the task as cancelled.
 */
export const CANCELLING_STAGE = 'cancelling';

/** No cancel is stored. SQL: null <> 'x' is not true, so the null is named. */
export const NOT_CANCELLING_WHERE = {
    OR: [{ stage: null }, { stage: { not: CANCELLING_STAGE } }],
} satisfies Prisma.TaskStatusWhereInput;

type TaskProgress = { status: string; responseBody: string | null; updatedAt: Date };

/** The task server still works on the task: it has not ended, and no result arrived. */
export function isTaskRunning(task: Pick<TaskProgress, 'status' | 'responseBody'>): boolean {
    return !isTaskFinished(task.status) && task.responseBody === null;
}

/**
 * `isTaskRunning`, as a query. Every write that ends a running task without a
 * result carries it, so that one write ends the task and the later ones do
 * nothing. A write that ended nothing has no effects after it.
 */
export const TASK_RUNNING_WHERE = {
    status: { notIn: FINISHED_TASK_STATUSES },
    responseBody: null,
} satisfies Prisma.TaskStatusWhereInput;

/**
 * Whether the row may go. The delete of a running task would hide it while the
 * task server works on, and would let a second run start next to it: cancel it
 * first. A result being written is left alone for as long as a replay leaves it.
 */
export function isTaskDeletable(task: TaskProgress, now: number = Date.now()): boolean {
    return isTaskFinished(task.status)
        || (task.responseBody !== null && now - task.updatedAt.getTime() >= CLAIM_REPLAY_AFTER_MS);
}

/** Why `isTaskDeletable` refuses. A task whose result is being written cannot be cancelled, so the text names both cases. */
export const TASK_NOT_DELETABLE_MESSAGE =
    'The task is still running: cancel it first. If its result is being written, wait for it to finish.';
