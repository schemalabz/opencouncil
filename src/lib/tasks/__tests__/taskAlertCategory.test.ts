/** @jest-environment node */
// The Discord channel that a task alert reaches, from the task callback to the
// webhook. discord.ts is not mocked: only its transport is.

const mockFindUnique = jest.fn();
const mockCreate = jest.fn();
const prismaStub = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prismaStub),
    taskStatus: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: (...args: unknown[]) => mockFindUnique(...args),
        create: (...args: unknown[]) => mockCreate(...args),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
};
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: prismaStub }));
jest.mock('@/env.mjs', () => ({
    env: {
        NEXTAUTH_URL: 'https://opencouncil.gr',
        NEXTAUTH_SECRET: 'test-secret',
        TASK_API_URL: 'https://tasks.test',
        TASK_API_KEY: 'key',
        DISCORD_WEBHOOK_URL_TODO: 'https://discord.test/todo',
        DISCORD_WEBHOOK_URL_TASKS: 'https://discord.test/tasks',
    },
}));
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
jest.mock('next/headers', () => ({ headers: async () => new Map() }));
jest.mock('@/lib/auth', () => ({ withRight: jest.fn() }));
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: async () => 'greece' }));
jest.mock('@/lib/db/accounts', () => ({ hasGoogleAccount: async () => true }));
jest.mock('@/lib/notifications/meetingNotifications', () => ({ notifySubscribersOfTask: jest.fn() }));
jest.mock('../pipelineRules', () => ({ findConflictingTask: jest.fn().mockResolvedValue(null) }));
jest.mock('../registry', () => ({ taskHandlers: {}, taskTerminalHooks: {} }));

import type { AdministrativeBodyType, BodyTier } from '@prisma/client';
import type { TaskUpdate } from '@/lib/apiTypes';
import type { MeetingTaskType } from '../types';
import { handleTaskUpdate, startTask } from '../tasks';

type Body = { type: AdministrativeBodyType; tier: BodyTier };
const MINUTES_URL = 'https://files.test/minutes.pdf';
const YOUTH: Body = { type: 'youthCouncil', tier: 'secondary' };
const COUNCIL: Body = { type: 'council', tier: 'primary' };

const taskOf = (type: MeetingTaskType, body: Body | null, municipalMinutesUrl: string | null = null) => ({
    id: 'task-1',
    type,
    status: 'pending',
    stage: null,
    responseBody: null,
    cityId: 'athens',
    councilMeetingId: 'm-1',
    createdAt: new Date('2026-12-30T10:00:00Z'),
    councilMeeting: {
        name: 'Συνεδρίαση', name_en: 'Meeting', kind: null, sessionNumber: null, urgent: null,
        dateTime: new Date('2026-12-30T10:00:00Z'),
        municipalMinutesUrl,
        administrativeBody: body && { name: 'Σώμα', name_en: 'Body', ...body },
        city: { name_en: 'Athens', timezone: 'Europe/Athens' },
    },
});

const fetchMock = jest.fn();
beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
});
afterEach(() => jest.restoreAllMocks());

/** The alerts posted, by category. The callback does not wait for its alert. */
async function alerts() {
    await new Promise((resolve) => setImmediate(resolve));
    return fetchMock.mock.calls
        .filter(([url]) => url.startsWith('https://discord.test/'))
        .map(([url, init]) => ({ category: url.split('/').pop(), embed: JSON.parse(init.body).embeds[0] }));
}

const SUCCESS: TaskUpdate<unknown> = { status: 'success', stage: '', progressPercent: 100, version: 1, result: { updateUtterances: [] } };
const SUCCESS_WITHOUT_RESULT: TaskUpdate<unknown> = { ...SUCCESS, result: undefined };
const ERROR: TaskUpdate<unknown> = { status: 'error', stage: '', progressPercent: 0, version: 1, error: 'boom' };

async function callback(
    type: MeetingTaskType, body: Body | null, update: TaskUpdate<unknown>,
    { handler = jest.fn().mockResolvedValue(undefined), minutes = null }: { handler?: jest.Mock; minutes?: string | null } = {},
) {
    mockFindUnique.mockResolvedValue(taskOf(type, body, minutes));
    await handleTaskUpdate('task-1', update, handler);
    return alerts();
}

describe('the channel of a completed fixTranscript', () => {
    describe.each([
        { how: 'with a result', update: SUCCESS },
        { how: 'with no result', update: SUCCESS_WITHOUT_RESULT },
    ])('$how', ({ update }) => {
        it.each([
            { name: 'a youth council', body: YOUTH, category: 'todo' },
            { name: 'a youth council of the primary tier', body: { ...YOUTH, tier: 'primary' as const }, category: 'todo' },
            { name: 'a youth council, with the municipal minutes', body: YOUTH, minutes: MINUTES_URL, category: 'tasks' },
            { name: 'a municipal council', body: COUNCIL, category: 'tasks' },
            { name: 'a municipal council, with the municipal minutes', body: COUNCIL, minutes: MINUTES_URL, category: 'tasks' },
            { name: 'a council of the secondary tier', body: { ...COUNCIL, tier: 'secondary' as const }, category: 'tasks' },
            { name: 'no body', body: null, category: 'tasks' },
        ])('$name: $category', async ({ body, minutes, category }) => {
            expect((await callback('fixTranscript', body, update, { minutes })).map((alert) => alert.category)).toEqual([category]);
        });
    });

    it('moves the message only: its text and its colour stay', async () => {
        const [youth] = await callback('fixTranscript', YOUTH, SUCCESS);
        fetchMock.mockClear();
        const [council] = await callback('fixTranscript', COUNCIL, SUCCESS);
        const { timestamp: _youthTime, ...youthEmbed } = youth.embed;
        const { timestamp: _councilTime, ...councilEmbed } = council.embed;
        expect(youthEmbed).toEqual(councilEmbed);
    });
});

describe('the other task alerts of a youth council', () => {
    it.each(['transcribe', 'fixFromMinutes', 'summarize', 'generateHighlight', 'generateVoiceprint'] as const)('%s completed: tasks', async (type) => {
        expect((await callback(type, YOUTH, SUCCESS)).map((alert) => alert.category)).toEqual(['tasks']);
    });

    it('fixTranscript started: tasks', async () => {
        mockCreate.mockResolvedValue(taskOf('fixTranscript', YOUTH));
        await startTask('fixTranscript', {}, 'm-1', 'athens');
        expect((await alerts()).map((alert) => alert.category)).toEqual(['tasks']);
    });

    it('the callback reads the URL of the minutes', async () => {
        await callback('fixTranscript', YOUTH, SUCCESS);
        expect(mockFindUnique.mock.calls[0][0].include.councilMeeting.select).toHaveProperty('municipalMinutesUrl', true);
    });

    // The caller gets the started task back, and the URL is private.
    it('a started task does not read the URL of the minutes', async () => {
        mockCreate.mockResolvedValue(taskOf('fixTranscript', YOUTH));
        await startTask('fixTranscript', {}, 'm-1', 'athens');
        expect(mockCreate.mock.calls[0][0].include.councilMeeting.select).not.toHaveProperty('municipalMinutesUrl');
    });

    it('fixTranscript failed, on the task server or in its handler: todo', async () => {
        expect((await callback('fixTranscript', YOUTH, ERROR, { minutes: MINUTES_URL })).map((alert) => alert.category)).toEqual(['todo']);
        fetchMock.mockClear();
        const [alert, ...rest] = await callback('fixTranscript', YOUTH, SUCCESS, { handler: jest.fn().mockRejectedValue(new Error('boom')) });
        expect(rest).toEqual([]);
        expect(alert.category).toBe('todo');
        expect(alert.embed.description).toContain('Failed');
    });
});
