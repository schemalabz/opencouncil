import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db/prisma';
import { TASK_RUNNING_WHERE } from './resultStage';
import type { MeetingTaskType } from './types';

/**
 * Steps that must not run at the same time on one meeting. A transcribe
 * replaces the segments when its result arrives; a fixTranscript or a
 * summarize that ran meanwhile worked on rows that are gone by then, and the
 * money it cost is lost with them. The two correction steps edit the same
 * text, so neither runs beside the other. A summarize that ran beside
 * fixFromMinutes would save a summary of the text before the correction, and
 * the summarize that the correction starts would be refused as running. The
 * rule holds in both directions and `force` does not lift it.
 */
const EXCLUSIVE_WITH: Partial<Record<MeetingTaskType, readonly MeetingTaskType[]>> = {
    transcribe: ['fixTranscript', 'fixFromMinutes', 'summarize'],
    fixTranscript: ['transcribe', 'fixFromMinutes'],
    fixFromMinutes: ['transcribe', 'fixTranscript', 'summarize'],
    summarize: ['transcribe', 'fixFromMinutes'],
};

/**
 * A transcribe that keeps the automatic passes (the livestream poll and the
 * unattended pass) from starting another one on its meeting: any that did not
 * fail. A cancelled one counts, because a person stopped it, so a person starts
 * the next one. It blocks also after a later run that a person started and that
 * failed: the passes do not retry that run.
 */
export const BLOCKS_AUTOMATIC_TRANSCRIBE_WHERE = {
    type: 'transcribe',
    status: { not: 'failed' },
} satisfies Prisma.TaskStatusWhereInput;

/** `BLOCKS_AUTOMATIC_TRANSCRIBE_WHERE` in memory. */
export function blocksAutomaticTranscribe(task: { type: string; status: string }): boolean {
    return task.type === 'transcribe' && task.status !== 'failed';
}

/**
 * A task of the meeting that is still running and excludes `taskType`, or null.
 *
 * A task whose result has arrived (responseBody set) no longer counts: the
 * task server is done with it, its handler is writing the rows, and that
 * handler is what starts the next step (transcribe → fixTranscript) before
 * the status reads succeeded.
 */
export async function findConflictingTask(
    taskType: MeetingTaskType,
    cityId: string,
    councilMeetingId: string,
    db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<{ id: string; type: string } | null> {
    const blockers = EXCLUSIVE_WITH[taskType];
    if (!blockers) return null;
    return db.taskStatus.findFirst({
        where: {
            cityId,
            councilMeetingId,
            type: { in: [...blockers] },
            ...TASK_RUNNING_WHERE,
        },
        select: { id: true, type: true },
    });
}
