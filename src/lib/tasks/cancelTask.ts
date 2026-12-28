import 'server-only';
import { env } from '@/env.mjs';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import prisma from '@/lib/db/prisma';
import { CANCELLING_STAGE, TASK_RUNNING_WHERE, isTaskRunning } from './resultStage';
import { handleTaskUpdate } from './tasks';
import { taskScope } from './types';

/**
 * - 'cancelling': the task server took the request, and the app stored it. A
 *   running task stops at its next checkpoint, and the server then posts the
 *   `cancelled` callback. If the task finishes or fails first, its result or its
 *   error is dropped and the task ends as cancelled.
 * - 'cancelled': the task ended as cancelled. Its callback came before the app
 *   stored the cancel, or the task server does not know the task, so no callback
 *   comes and the task ended here.
 * - 'notRunning': the task ended in another way, or its result arrived, before
 *   the app stored the cancel.
 * - 'starting': the task server does not know the task yet.
 * - 'unavailable': the task server did not answer as expected. It can still have
 *   taken the request.
 */
export type CancelTaskOutcome = 'cancelling' | 'cancelled' | 'notRunning' | CancelTaskRefusal;

/** The outcomes that leave the task running, each with its message (`cancelErrors`). */
export type CancelTaskRefusal = 'starting' | 'unavailable';

/** startTask writes the row before it calls the task server, so a new row can be unknown there. */
const START_GRACE_MS = 60_000;

/** What the task server says: it took the request, it has no such task, or neither. */
async function requestCancel(taskId: string): Promise<'accepted' | 'unknown' | 'unavailable'> {
    try {
        const response = await fetch(`${env.TASK_API_URL}/tasks/${encodeURIComponent(taskId)}/cancel`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.TASK_API_KEY}` },
            signal: AbortSignal.timeout(15_000),
            cache: 'no-store',
        });
        if (response.ok) return 'accepted';
        // A proxy or a wrong address answers 404 too. Only the task server's own
        // answer says that the task is gone.
        const body: { error?: unknown } | null = await response.json().catch(() => null);
        if (response.status === 404 && body?.error === 'Task not found') return 'unknown';
        console.error(`Cancel of task ${taskId} failed: HTTP ${response.status}`);
    } catch (error) {
        console.error(`Cancel of task ${taskId} failed:`, error);
    }
    return 'unavailable';
}

/** What to tell the caller about a task that no longer runs. */
async function endedOutcome(taskId: string): Promise<'cancelled' | 'notRunning'> {
    const after = await prisma.taskStatus.findUnique({ where: { id: taskId }, select: { status: true } });
    return after?.status === 'cancelled' ? 'cancelled' : 'notRunning';
}

/** Stop a running task. It asks for the same right as the delete of the task. */
export async function cancelTask(taskId: string): Promise<CancelTaskOutcome> {
    const task = await prisma.taskStatus.findUnique({
        where: { id: taskId },
        select: { type: true, cityId: true, councilMeetingId: true, status: true, responseBody: true, createdAt: true },
    });
    await withUserAuthorizedToEdit(task ? taskScope(task) : {});
    if (task?.status === 'cancelled') return 'cancelled';
    if (!task || !isTaskRunning(task)) return 'notRunning';

    const answer = await requestCancel(taskId);
    if (answer === 'unavailable') return 'unavailable';

    if (answer === 'unknown') {
        if (Date.now() - task.createdAt.getTime() < START_GRACE_MS) return 'starting';
        // The callback that will never come: the same path also runs the terminal hooks.
        await handleTaskUpdate(taskId, { status: 'cancelled', stage: 'cancelled', progressPercent: 100, version: undefined }, async () => {});
        return endedOutcome(taskId);
    }

    // The callback can arrive first; it must not be overwritten.
    const { count } = await prisma.taskStatus.updateMany({
        where: { id: taskId, ...TASK_RUNNING_WHERE },
        data: { stage: CANCELLING_STAGE },
    });
    return count > 0 ? 'cancelling' : endedOutcome(taskId);
}
