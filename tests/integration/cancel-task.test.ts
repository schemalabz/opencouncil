/** @jest-environment node */
const mockTerminalHook = jest.fn();
jest.mock('@/lib/tasks/registry', () => ({ taskHandlers: {}, taskTerminalHooks: { pollDecisions: (...args: unknown[]) => mockTerminalHook(...args) } }));
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
jest.mock('@/lib/notifications/meetingNotifications', () => ({ notifySubscribersOfTask: jest.fn() }));
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn(), withRight: jest.fn() }));
jest.mock('@/lib/tasks/generateHighlight', () => ({ handleGenerateHighlightResult: jest.fn() }));
jest.mock('@/lib/discord', () => ({
    ...jest.requireActual('@/lib/discord'),
    sendTaskAdminAlert: jest.fn(),
    sendPollDecisionsBatchCompletedAlert: jest.fn(),
}));

import prisma from '@/lib/db/prisma';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { deleteTaskStatus } from '@/lib/db/tasks';
import { sendPollDecisionsBatchCompletedAlert } from '@/lib/discord';
import { cancelTask } from '@/lib/tasks/cancelTask';
import { checkBatchCompletionAndAlert } from '@/lib/tasks/pollDecisions';
import { CLAIM_REPLAY_AFTER_MS, RESULT_PERSISTING_STAGE } from '@/lib/tasks/resultStage';
import { checkTaskIdempotency, handleTaskUpdate, startTask } from '@/lib/tasks/tasks';
import { resetDatabase } from '../helpers/test-db';
import { createCity, createMeeting, createTaskStatus } from '../helpers/factories';

const LONG_AGO = new Date(Date.now() - 60 * 60_000);
const mockFetch = jest.fn();
const realFetch = global.fetch;
const answer = (status: number, body: unknown) =>
    mockFetch.mockResolvedValue({ ok: status < 400, status, json: async () => body });
const gone = () => answer(404, { error: 'Task not found' });

const makeTask = (data: Record<string, unknown> = {}) =>
    createTaskStatus('meeting', 'city', { type: 'transcribe', requestBody: '{}', createdAt: LONG_AGO, ...data });
const stored = (id: string) => prisma.taskStatus.findUnique({ where: { id } });
const progress = { status: 'processing', stage: 'transcribing', progressPercent: 40, version: 1 } as const;
const cancelled = { status: 'cancelled', stage: 'cancelled', progressPercent: 100, version: 1 } as const;

beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = mockFetch as never;
    (withUserAuthorizedToEdit as jest.Mock).mockResolvedValue(undefined);
    await resetDatabase(prisma);
    await createCity({ id: 'city' });
    await createMeeting('city', { id: 'meeting' });
});
afterAll(() => { global.fetch = realFetch; });

describe('cancelTask', () => {
    it('keeps the task running, as cancelling, until the task server confirms', async () => {
        const task = await makeTask();
        answer(200, { status: 'cancelling' });

        expect(await cancelTask(task.id)).toBe('cancelling');
        expect(mockFetch.mock.calls[0][0]).toMatch(new RegExp(`/tasks/${task.id}/cancel$`));
        expect(mockFetch.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer test-task-key' } });
        // A report that was on its way does not hide the cancel.
        await handleTaskUpdate(task.id, progress, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status: 'pending', stage: 'cancelling' });
        expect(await checkTaskIdempotency('transcribe', 'city', 'meeting')).toMatchObject({ blockedReason: 'already_running' });

        await handleTaskUpdate(task.id, cancelled, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status: 'cancelled', stage: null });
        expect(await checkTaskIdempotency('transcribe', 'city', 'meeting')).toMatchObject({ proceed: true });
    });

    it('still stores the progress of a task that has no stage yet', async () => {
        const task = await makeTask();
        await handleTaskUpdate(task.id, progress, jest.fn());
        expect(await stored(task.id)).toMatchObject({ stage: 'transcribing', percentComplete: 40 });
    });

    it('leaves the stage of a result that arrives while the cancel request is open', async () => {
        const task = await makeTask();
        let finishWriting = () => {};
        let callback: Promise<unknown> = Promise.resolve();
        mockFetch.mockImplementationOnce(async () => {
            await new Promise<void>(writing => {
                callback = handleTaskUpdate(task.id, { ...progress, status: 'success', result: {} }, () => {
                    writing();
                    return new Promise<void>(resolve => { finishWriting = resolve; });
                });
            });
            return { ok: true, status: 200, json: async () => ({ status: 'cancelling' }) };
        });

        await cancelTask(task.id);
        expect(await stored(task.id)).toMatchObject({ status: 'pending', stage: RESULT_PERSISTING_STAGE });
        finishWriting();
        await callback;
        expect(await stored(task.id)).toMatchObject({ status: 'succeeded' });
    });

    it('ends a task that the task server lost, and runs its terminal hook', async () => {
        const task = await makeTask({ type: 'pollDecisions' });
        gone();
        expect(await cancelTask(task.id)).toBe('cancelled');
        expect(await stored(task.id)).toMatchObject({ status: 'cancelled' });
        expect(mockTerminalHook).toHaveBeenCalledTimes(1);
    });

    it('does not end a new task that the task server does not know yet', async () => {
        const task = await makeTask({ createdAt: new Date() });
        gone();
        expect(await cancelTask(task.id)).toBe('starting');
        expect(await stored(task.id)).toMatchObject({ status: 'pending' });
    });

    it.each([
        ['a 404 that is not the task server\'s', () => answer(404, null)],
        ['a server error', () => answer(500, { error: 'Task not found' })],
        ['no answer', () => mockFetch.mockRejectedValue(new Error('offline'))],
    ])('changes nothing on %s', async (_label, arrange) => {
        const task = await makeTask();
        arrange();
        expect(await cancelTask(task.id)).toBe('unavailable');
        expect(await stored(task.id)).toEqual(task);
    });

    it.each([
        ['ended', { status: 'succeeded' }],
        ['has a result being written', { responseBody: '{}' }],
    ])('asks nothing of the task server for a task that %s', async (_label, data) => {
        const task = await makeTask(data);
        expect(await cancelTask(task.id)).toBe('notRunning');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it("checks the caller on the task's own scope before it does anything", async () => {
        const task = await makeTask();
        (withUserAuthorizedToEdit as jest.Mock).mockRejectedValue(new Error('Not authorized'));
        await expect(cancelTask(task.id)).rejects.toThrow('Not authorized');
        expect(withUserAuthorizedToEdit).toHaveBeenCalledWith({ cityId: 'city', councilMeetingId: 'meeting' });
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

describe('a task that ends', () => {
    it('sends the batch alert once when the cancelled callback arrives twice', async () => {
        mockTerminalHook.mockImplementationOnce(checkBatchCompletionAndAlert).mockImplementationOnce(checkBatchCompletionAndAlert);
        await makeTask({ type: 'pollDecisions', status: 'succeeded' });
        const task = await makeTask({ type: 'pollDecisions' });

        await handleTaskUpdate(task.id, cancelled, jest.fn());
        await handleTaskUpdate(task.id, cancelled, jest.fn());

        expect(sendPollDecisionsBatchCompletedAlert).toHaveBeenCalledTimes(1);
        mockTerminalHook.mockReset();
    });

    /** A start call that the task server answers with an error, after `meanwhile` happened to the task. */
    const failStart = (meanwhile: (taskId: string) => Promise<unknown>) => {
        mockFetch.mockImplementationOnce(async () => {
            const task = await prisma.taskStatus.findFirstOrThrow({ where: { type: 'transcribe' } });
            await meanwhile(task.id);
            return { ok: false, status: 504, statusText: 'Gateway Timeout', text: async () => 'too late' };
        });
        return expect(startTask('transcribe', {}, 'meeting', 'city')).rejects.toThrow('Failed to start task: Gateway Timeout (too late)');
    };

    it('stays cancelled when its start call fails afterwards, and the caller still gets the error', async () => {
        await failStart(id => handleTaskUpdate(id, cancelled, jest.fn()));
        expect(await prisma.taskStatus.findFirst()).toMatchObject({ status: 'cancelled', failureReason: null });
    });

    it('fails on a failed start call, and keeps the stage that the task server reported', async () => {
        await failStart(id => handleTaskUpdate(id, progress, jest.fn()));
        expect(await prisma.taskStatus.findFirst()).toMatchObject({
            status: 'failed', stage: 'transcribing', failureReason: 'Failed to start task: Gateway Timeout (too late)',
        });
    });

    it('does not stay cancelling when its start call fails after a cancel request', async () => {
        await failStart(async id => {
            mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'cancelling' }) });
            expect(await cancelTask(id)).toBe('cancelling');
        });
        expect(await prisma.taskStatus.findFirst()).toMatchObject({ status: 'failed', stage: null });
    });

    it.each([
        ['fails', { status: 'error', error: 'boom' }, 'failed'],
        ['succeeds with a result', { status: 'success', result: {} }, 'succeeded'],
        ['succeeds without a result', { status: 'success' }, 'succeeded'],
    ] as const)('does not stay cancelling when it %s before the cancel takes effect', async (_label, end, status) => {
        const task = await makeTask();
        answer(200, { status: 'cancelling' });
        await cancelTask(task.id);
        await handleTaskUpdate(task.id, { ...progress, ...end }, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status, stage: null });
    });

    it('keeps the last reported stage when it fails', async () => {
        const task = await makeTask();
        await handleTaskUpdate(task.id, progress, jest.fn());
        await handleTaskUpdate(task.id, { ...progress, status: 'error', stage: 'finished', error: 'boom' }, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status: 'failed', stage: 'transcribing' });
    });
});

describe('deleteTaskStatus', () => {
    it.each(['succeeded', 'failed', 'cancelled'])('deletes a %s task', async (status) => {
        const task = await makeTask({ status });
        await deleteTaskStatus(task.id);
        expect(await stored(task.id)).toBeNull();
    });

    it('refuses a running task', async () => {
        const task = await makeTask();
        await expect(deleteTaskStatus(task.id)).rejects.toThrow('cancel it first. If its result is being written, wait for it to finish');
        expect(await stored(task.id)).not.toBeNull();
    });

    it('leaves a result that is being written, until a replay could take it', async () => {
        const task = await makeTask({ responseBody: '{}' });
        await expect(deleteTaskStatus(task.id)).rejects.toThrow('cancel it first. If its result is being written, wait for it to finish');
        await prisma.$executeRaw`UPDATE "TaskStatus" SET "updatedAt" = ${new Date(Date.now() - CLAIM_REPLAY_AFTER_MS - 1000)} WHERE id = ${task.id}`;
        await deleteTaskStatus(task.id);
        expect(await stored(task.id)).toBeNull();
    });
});
