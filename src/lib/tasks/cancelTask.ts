import 'server-only';
import { env } from '@/env.mjs';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import prisma from '@/lib/db/prisma';
import { CANCELLING_STAGE, isTaskRunning } from './resultStage';
import { handleTaskUpdate } from './tasks';
import { FINISHED_TASK_STATUSES, taskScope } from './types';

/**
 * - 'cancelling': the task server took the request. A running task stops at its
 *   next checkpoint, and the server then posts the `cancelled` callback.
 * - 'cancelled': the task ended as cancelled. Either it was so before the
 *   request, or the task server does not know the task, so no callback comes
 *   and the task ended here.
 * - 'notRunning': the task ended in another way, or its result arrived, before the request.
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
        const after = await prisma.taskStatus.findUnique({ where: { id: taskId }, select: { status: true } });
        return after?.status === 'cancelled' ? 'cancelled' : 'notRunning';
    }

    // The callback can arrive first; it must not be overwritten.
    await prisma.taskStatus.updateMany({
        where: { id: taskId, status: { notIn: FINISHED_TASK_STATUSES }, responseBody: null },
        data: { stage: CANCELLING_STAGE },
    });
    return 'cancelling';
}
