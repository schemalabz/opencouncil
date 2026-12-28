/** @jest-environment node */
const mockTerminalHook = jest.fn();
const mockHandler = jest.fn();
jest.mock('@/lib/tasks/registry', () => ({ taskHandlers: { transcribe: (...args: unknown[]) => mockHandler(...args), summarize: (...args: unknown[]) => mockHandler(...args), pollDecisions: (...args: unknown[]) => mockHandler(...args) }, taskTerminalHooks: { pollDecisions: (...args: unknown[]) => mockTerminalHook(...args) } }));
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
jest.mock('@/lib/notifications/meetingNotifications', () => ({ notifySubscribersOfTask: jest.fn() }));
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn(), withRight: jest.fn() }));
jest.mock('@/lib/tasks/generateHighlight', () => ({ handleGenerateHighlightResult: jest.fn() }));
jest.mock('@/lib/discord', () => ({
    ...jest.requireActual('@/lib/discord'),
    sendTaskAdminAlert: jest.fn(),
    sendPollDecisionsBatchCompletedAlert: jest.fn(),
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/cities/[cityId]/meetings/[meetingId]/taskStatuses/[taskStatusId]/route';
import prisma from '@/lib/db/prisma';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { deleteTaskStatus } from '@/lib/db/tasks';
import { sendPollDecisionsBatchCompletedAlert, sendTaskAdminAlert } from '@/lib/discord';
import { notifySubscribersOfTask } from '@/lib/notifications/meetingNotifications';
import { mintCallbackToken } from '@/lib/tasks/callbackToken';
import { cancelTask } from '@/lib/tasks/cancelTask';
import { checkBatchCompletionAndAlert } from '@/lib/tasks/pollDecisions';
import { CLAIM_REPLAY_AFTER_MS, RESULT_PERSISTING_STAGE } from '@/lib/tasks/resultStage';
import { checkTaskIdempotency, handleTaskUpdate, startTask } from '@/lib/tasks/tasks';
import { UNATTENDED_START_DELAY_MS, transcribeUnattendedMeetings } from '@/lib/tasks/unattendedTranscription';
import { resetDatabase } from '../helpers/test-db';
import { createAdministrativeBody, createCity, createMeeting, createTaskStatus } from '../helpers/factories';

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
/** The callback as the task server sends it. */
const post = (taskId: string, update: unknown) => POST(
    new NextRequest(`http://localhost/api/cities/city/meetings/meeting/taskStatuses/${taskId}?token=${mintCallbackToken(taskId)}`, { method: 'POST', body: JSON.stringify(update) }),
    { params: Promise.resolve({ cityId: 'city', meetingId: 'meeting', taskStatusId: taskId }) },
);
const cancel = async (taskId: string) => {
    answer(200, { status: 'cancelling' });
    expect(await cancelTask(taskId)).toBe('cancelling');
};
const expectDropped = async (taskId: string) => {
    expect(await stored(taskId)).toMatchObject({ status: 'cancelled', stage: null, responseBody: null, failureReason: null });
    expect(mockHandler).not.toHaveBeenCalled();
    expect(sendTaskAdminAlert).not.toHaveBeenCalled();
    expect(notifySubscribersOfTask).not.toHaveBeenCalled();
};
/** Run `callback` with a cancel that is stored right after the callback read the task. */
const withCancelAfterRead = async (taskId: string, callback: () => Promise<unknown>) => {
    const findUnique = prisma.taskStatus.findUnique.bind(prisma.taskStatus);
    const read = jest.spyOn(prisma.taskStatus, 'findUnique').mockImplementationOnce((async (args: Parameters<typeof findUnique>[0]) => {
        const row = await findUnique(args);
        await cancel(taskId);
        return row;
    }) as never);
    try {
        await callback();
    } finally {
        read.mockRestore();
    }
};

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

        expect(await cancelTask(task.id)).toBe('notRunning');
        expect(await stored(task.id)).toMatchObject({ status: 'pending', stage: RESULT_PERSISTING_STAGE });
        finishWriting();
        await callback;
        expect(await stored(task.id)).toMatchObject({ status: 'succeeded' });
    });

    it.each([
        ['a success with a result', { status: 'success', result: {} }, 'notRunning'],
        ['a success without a result', { status: 'success' }, 'notRunning'],
        ['an error', { status: 'error', error: 'boom' }, 'notRunning'],
        ['a cancelled callback', { status: 'cancelled' }, 'cancelled'],
    ] as const)('says how the task ended when %s arrives while the cancel request is open', async (_label, end, outcome) => {
        const task = await makeTask();
        mockFetch.mockImplementationOnce(async () => {
            await handleTaskUpdate(task.id, { ...progress, ...end }, jest.fn());
            return { ok: true, status: 200, json: async () => ({ status: 'cancelling' }) };
        });
        expect(await cancelTask(task.id)).toBe(outcome);
    });

    it('still reads as cancelling when a person asks again', async () => {
        const task = await makeTask();
        answer(200, { status: 'cancelling' });
        await cancelTask(task.id);
        expect(await cancelTask(task.id)).toBe('cancelling');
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

describe('a success for a task that a person cancelled', () => {
    const withResult = { ...progress, status: 'success', stage: 'finished', result: { transcript: 'paid' } } as const;
    const withoutResult = { ...progress, status: 'success', stage: 'finished' } as const;

    describe.each([['with a result', withResult], ['without a result', withoutResult]])('%s', (_label, success) => {
        it.each(['transcribe', 'summarize'])('ends the %s task as cancelled, and starts nothing', async (type) => {
            const task = await makeTask({ type });
            await cancel(task.id);
            expect((await post(task.id, success)).status).toBe(200);
            await expectDropped(task.id);
        });

        it('runs the terminal hook once, also when the callbacks repeat', async () => {
            const task = await makeTask({ type: 'pollDecisions' });
            await cancel(task.id);
            await post(task.id, success);
            await post(task.id, success);
            await post(task.id, cancelled);
            await expectDropped(task.id);
            expect(mockTerminalHook).toHaveBeenCalledTimes(1);
        });

        it('sees a cancel that is stored after the callback read the task', async () => {
            const task = await makeTask({ type: 'pollDecisions' });
            await withCancelAfterRead(task.id, () => handleTaskUpdate(task.id, success, mockHandler));
            await expectDropped(task.id);
            expect(mockTerminalHook).toHaveBeenCalledTimes(1);
        });
    });

    it.each([['with a result', withResult], ['without a result', withoutResult]])('answers 409 %s when the task was already cancelled, and stores nothing', async (_label, success) => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const task = await makeTask({ type: 'pollDecisions', status: 'cancelled' });
            expect((await post(task.id, success)).status).toBe(409);
            expect(await stored(task.id)).toEqual(task);
            await expectDropped(task.id);
            expect(mockTerminalHook).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('was already cancelled'));
        } finally {
            warn.mockRestore();
        }
    });

    it('answers 200 to a success that repeats while its result is written, and after it', async () => {
        const task = await makeTask();
        let repeated: Response | undefined;
        mockHandler.mockImplementationOnce(async () => { repeated = await post(task.id, withResult); });
        expect((await post(task.id, withResult)).status).toBe(200);
        expect(repeated?.status).toBe(200);
        const succeeded = await stored(task.id);
        expect(succeeded).toMatchObject({ status: 'succeeded' });

        expect((await post(task.id, withResult)).status).toBe(200);
        expect((await post(task.id, withoutResult)).status).toBe(200);
        expect(mockHandler).toHaveBeenCalledTimes(1);
        expect(await stored(task.id)).toEqual(succeeded);
    });

    it.each([
        ['cancelled', cancelled],
        ['error', { ...progress, status: 'error', error: 'boom' }],
        ['processing', progress],
    ])('answers 200 to a %s callback that changes nothing', async (_label, update) => {
        const task = await makeTask({ status: 'cancelled' });
        expect((await post(task.id, update)).status).toBe(200);
        expect(await stored(task.id)).toEqual(task);
    });

    it('still succeeds when the result arrives first and the cancel after it', async () => {
        const task = await makeTask();
        // The task server accepts the cancel while the handler writes the result.
        mockFetch.mockImplementationOnce(async () => {
            let written: Promise<unknown> = Promise.resolve();
            await new Promise<void>(writing => {
                mockHandler.mockImplementationOnce(async () => { writing(); });
                written = post(task.id, withResult);
            });
            await written;
            return { ok: true, status: 200, json: async () => ({ status: 'cancelling' }) };
        });
        expect(await cancelTask(task.id)).toBe('notRunning');
        expect(mockHandler).toHaveBeenCalledTimes(1);
        const after = await stored(task.id);
        expect(after).toMatchObject({ status: 'succeeded' });
        expect(JSON.parse(after!.responseBody!)).toMatchObject(withResult.result);
    });
});

/** The unattended pass takes the meeting unless a transcription of it holds the pass back. */
const makeMeetingUnattended = async () => {
    const body = await createAdministrativeBody('city', { type: 'youthCouncil' });
    await prisma.councilMeeting.update({
        where: { cityId_id: { cityId: 'city', id: 'meeting' } },
        data: { administrativeBodyId: body.id, youtubeUrl: 'https://youtu.be/meeting', dateTime: new Date(Date.now() - UNATTENDED_START_DELAY_MS - 60_000) },
    });
};
const automaticStarts = async () => (await transcribeUnattendedMeetings({ dryRun: true })).candidates;

describe('an error for a task that a person cancelled', () => {
    const failure = {
        ...progress, status: 'error', error: 'boom',
        mediaFailure: { reason: 'login_required', retryable: false, hint: 'Use a public recording.' },
    } as const;

    it('ends the transcription as cancelled, logs the error, and lets no automatic pass start it again', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            await makeMeetingUnattended();
            const task = await makeTask();
            await cancel(task.id);
            expect((await post(task.id, failure)).status).toBe(200);
            await expectDropped(task.id);
            expect(await automaticStarts()).toBe(0);
            expect(log).toHaveBeenCalledWith(expect.stringContaining('boom'));
        } finally {
            log.mockRestore();
        }
    });

    it('sees a cancel that is stored after the callback read the task', async () => {
        const task = await makeTask();
        await withCancelAfterRead(task.id, () => handleTaskUpdate(task.id, failure, mockHandler));
        await expectDropped(task.id);
    });

    it('runs the terminal hook once, also when the callbacks repeat', async () => {
        const task = await makeTask({ type: 'pollDecisions' });
        await cancel(task.id);
        await post(task.id, failure);
        await post(task.id, failure);
        await post(task.id, cancelled);
        await expectDropped(task.id);
        expect(mockTerminalHook).toHaveBeenCalledTimes(1);
    });

    it('still fails, with its reason and its alert, without a cancel', async () => {
        await makeMeetingUnattended();
        const task = await makeTask();
        await post(task.id, failure);
        expect(await stored(task.id)).toMatchObject({ status: 'failed', failureReason: 'boom' });
        expect(sendTaskAdminAlert).toHaveBeenCalledTimes(1);
        expect(sendTaskAdminAlert).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', error: 'boom' }));
        expect(await automaticStarts()).toBe(1);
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
    const failStart = (meanwhile: (taskId: string) => Promise<unknown>, type: 'transcribe' | 'pollDecisions' = 'transcribe') => {
        mockFetch.mockImplementationOnce(async () => {
            const task = await prisma.taskStatus.findFirstOrThrow({ where: { type } });
            await meanwhile(task.id);
            return { ok: false, status: 504, statusText: 'Gateway Timeout', text: async () => 'too late' };
        });
        return expect(startTask(type, {}, 'meeting', 'city')).rejects.toThrow('Failed to start task: Gateway Timeout (too late)');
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

    it.each(['transcribe', 'pollDecisions'] as const)('ends the %s task as cancelled, once, when its start call fails after an accepted cancel', async (type) => {
        await makeMeetingUnattended();
        await failStart(async id => {
            mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'cancelling' }) });
            expect(await cancelTask(id)).toBe('cancelling');
        }, type);
        const { id } = await prisma.taskStatus.findFirstOrThrow();
        await expectDropped(id);

        await post(id, cancelled);
        await expectDropped(id);
        if (type === 'transcribe') expect(await automaticStarts()).toBe(0);
        else expect(mockTerminalHook).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['fails', { status: 'error', error: 'boom' }],
        ['succeeds with a result', { status: 'success', result: {} }],
        ['succeeds without a result', { status: 'success' }],
    ] as const)('ends as cancelled when it %s before the cancel takes effect', async (_label, end) => {
        const task = await makeTask();
        answer(200, { status: 'cancelling' });
        await cancelTask(task.id);
        await handleTaskUpdate(task.id, { ...progress, ...end }, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status: 'cancelled', stage: null });
    });

    it('keeps the last reported stage when it fails, and when a later success recovers it', async () => {
        const task = await makeTask();
        await handleTaskUpdate(task.id, progress, jest.fn());
        await handleTaskUpdate(task.id, { ...progress, status: 'error', stage: 'finished', error: 'boom' }, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status: 'failed', stage: 'transcribing' });

        await handleTaskUpdate(task.id, { ...progress, status: 'success', stage: 'finished', result: {} }, jest.fn());
        expect(await stored(task.id)).toMatchObject({ status: 'succeeded', stage: 'transcribing', failureReason: null });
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
