/** @jest-environment node */
// Which Discord channel each alert reaches (#1199). The alerts that other
// modules build on sendAdminAlert, sendErrorAdminAlert and reportFailure name
// their category in the tests of those modules.
const mockEnv: Record<string, string | undefined> = {};
jest.mock('server-only', () => ({}));
jest.mock('@/env.mjs', () => ({ env: mockEnv }));
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: async () => 'greece' }));
jest.mock('@/lib/db/accounts', () => ({ hasGoogleAccount: async () => true }));
jest.mock('next/headers', () => ({ headers: async () => new Map() }));

import * as discord from '../discord';
import { ALERT_WEBHOOKS, sendAdminAlert, sendErrorAdminAlert, type AlertCategory } from '../discord-core';

const CATEGORIES = Object.keys(ALERT_WEBHOOKS) as AlertCategory[];
/**
 * The name that the variable of a category must have. It comes from the
 * category and not from the variable in the list: a test that reads both from
 * the list passes when two categories have their variables swapped.
 */
const variableOf = (category: AlertCategory) => `DISCORD_WEBHOOK_URL_${category.toUpperCase()}`;
const webhookOf = (category: AlertCategory) => `https://discord.test/${category}`;
const SHARED_WEBHOOK = 'https://discord.test/shared';

const fetchMock = jest.fn();
const postedTo = (): string[] => fetchMock.mock.calls.map(([url]) => url);

beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
    Object.assign(mockEnv, {
        NEXTAUTH_URL: 'https://opencouncil.gr',
        DISCORD_WEBHOOK_URL: SHARED_WEBHOOK,
        ...Object.fromEntries(CATEGORIES.map((category) => [variableOf(category), webhookOf(category)])),
    });
});

const city = { cityId: 'athens', cityName: 'Athens' };
const meeting = { ...city, meetingId: 'm-1', meetingName: 'Council' };

const task = (status: 'started' | 'completed' | 'failed', nextStepNeedsPerson?: boolean) =>
    () => discord.sendTaskAdminAlert({ ...meeting, status, taskType: 'summarize', taskId: 't-1', nextStepNeedsPerson });

const notificationsCreated = (autoSend: boolean) => () => discord.sendNotificationsCreatedAdminAlert({
    ...meeting, notificationType: 'beforeMeeting', notificationsCreated: 3, subjectsTotal: 5, autoSend,
});

const notificationsSent = (failed: number) => () => discord.sendNotificationsSentAdminAlert({
    ...meeting, notificationCount: 3, emailsSent: 3 - failed, failed, leftPending: failed,
});

const documentSent = (missingSubjects: number) => () => discord.sendDocumentSentAdminAlert({
    ...meeting, document: 'minutes', recipientEmails: ['office@example.org'], administrativeBodyName: 'Council', trigger: 'review', missingSubjects,
});

const batchStarted = (errors: { cityId: string; meetingId: string; error: string }[]) => () =>
    discord.sendPollDecisionsBatchStartedAlert({ dispatchedCount: 1, skippedCount: 0, meetings: [{ cityId: 'athens', meetingId: 'm-1' }], errors });

const batchCompleted = (totals: Partial<Parameters<typeof discord.sendPollDecisionsBatchCompletedAlert>[0]>) => () =>
    discord.sendPollDecisionsBatchCompletedAlert({
        succeededCount: 1, failedCount: 0, totalMatches: 0, totalReassignments: 0, totalConflicts: 0, totalExtractions: 0,
        totalUnplaced: 0, totalSuggested: 0, totalUnmatchedSubjects: 0, totalReadIssues: 0, totalUnread: 0, meetingBreakdown: [], ...totals,
    });

type SendFunction = Extract<keyof typeof discord, `send${string}`>;

/** Every alert of discord.ts. A new one does not compile until it is here with its category. */
const ALERTS: Record<SendFunction, { when: string; category: AlertCategory; send: () => Promise<void> }[]> = {
    sendMeetingCreatedAdminAlert: [
        { when: 'always', category: 'tasks', send: () => discord.sendMeetingCreatedAdminAlert({ ...meeting, meetingDate: new Date('2026-12-30T10:00:00Z') }) },
    ],
    sendTaskAdminAlert: [
        { when: 'the task started', category: 'tasks', send: task('started') },
        { when: 'the task completed', category: 'tasks', send: task('completed') },
        { when: 'the task completed and a person must start the next step', category: 'todo', send: task('completed', true) },
        { when: 'the task failed', category: 'todo', send: task('failed') },
    ],
    sendUserOnboardedAdminAlert: [
        { when: 'always', category: 'growth', send: () => discord.sendUserOnboardedAdminAlert({ ...city, onboardingSource: 'petition' }) },
    ],
    sendPersonClaimedAdminAlert: [
        { when: 'always', category: 'growth', send: () => discord.sendPersonClaimedAdminAlert({ ...city, personName: 'Fictional Person' }) },
    ],
    sendAccountDeletedAdminAlert: [
        { when: 'always', category: 'growth', send: () => discord.sendAccountDeletedAdminAlert({ deletedBy: 'self', roles: [{ role: 'admin', scope: 'Athens' }] }) },
    ],
    sendPetitionReceivedAdminAlert: [
        { when: 'always', category: 'growth', send: () => discord.sendPetitionReceivedAdminAlert({ ...city, isResident: true, isCitizen: true }) },
    ],
    sendNotificationSignupAdminAlert: [
        { when: 'always', category: 'growth', send: () => discord.sendNotificationSignupAdminAlert({ ...city, locationCount: 1, topicCount: 2 }) },
    ],
    sendNotificationsCreatedAdminAlert: [
        { when: 'they went out at once', category: 'tasks', send: notificationsCreated(true) },
        { when: 'they wait for approval', category: 'todo', send: notificationsCreated(false) },
    ],
    sendNotificationsFailedAdminAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendNotificationsFailedAdminAlert({ cityId: 'athens', meetingId: 'm-1', notificationType: 'release', error: 'boom' }) },
    ],
    sendNotificationsSentAdminAlert: [
        { when: 'every send worked', category: 'tasks', send: notificationsSent(0) },
        { when: 'a send failed', category: 'todo', send: notificationsSent(1) },
    ],
    sendHumanReviewCompletedAdminAlert: [
        {
            when: 'always', category: 'tasks', send: () => discord.sendHumanReviewCompletedAdminAlert({
                ...meeting,
                primaryReviewer: { userId: 'u-1', userName: 'Fictional Reviewer', userEmail: 'reviewer@example.org', editCount: 1 },
                secondaryReviewers: [], editCount: 1, totalUtterances: 10, estimatedReviewTimeMs: 60_000, totalReviewTimeMs: 60_000,
                sessionDurations: [60_000], sessionReviewerIds: ['u-1'], meetingDurationMs: 60_000, reviewEfficiency: 1,
            }),
        },
    ],
    sendDocumentSentAdminAlert: [
        { when: 'the document is complete', category: 'tasks', send: documentSent(0) },
        { when: 'a subject has no decision', category: 'todo', send: documentSent(1) },
    ],
    sendPollDecisionsBatchStartedAlert: [
        { when: 'every poll was dispatched', category: 'tasks', send: batchStarted([]) },
        { when: 'a dispatch failed', category: 'todo', send: batchStarted([{ cityId: 'athens', meetingId: 'm-2', error: 'boom' }]) },
    ],
    sendPollDecisionsBatchCompletedAlert: [
        { when: 'it linked decisions', category: 'tasks', send: batchCompleted({ totalMatches: 2 }) },
        { when: 'subjects have no decision yet', category: 'tasks', send: batchCompleted({ totalUnmatchedSubjects: 4 }) },
        { when: 'a poll failed', category: 'todo', send: batchCompleted({ failedCount: 1 }) },
        { when: 'a document has no subject', category: 'todo', send: batchCompleted({ totalUnplaced: 1 }) },
        { when: 'a decision is in conflict', category: 'todo', send: batchCompleted({ totalConflicts: 1 }) },
        { when: 'a linked decision was not read', category: 'todo', send: batchCompleted({ totalUnread: 1 }) },
    ],
    sendMinutesHeldForReadingAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendMinutesHeldForReadingAlert([{ cityId: 'athens', meetingId: 'm-1', unread: 1 }]) },
    ],
    sendDocumentSendFailedAdminAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendDocumentSendFailedAdminAlert({ document: 'minutes', cityId: 'athens', meetingId: 'm-1', error: 'boom' }) },
    ],
    sendLivestreamMatchedAlert: [
        { when: 'always', category: 'tasks', send: () => discord.sendLivestreamMatchedAlert({ ...meeting, videoUrl: 'https://video.test/1', videoTitle: 'Council', confidence: 0.9, reasoning: 'same date' }) },
    ],
    sendLivestreamRetriesExhaustedAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendLivestreamRetriesExhaustedAlert({ ...meeting, videoUrl: 'https://video.test/1', videoTitle: 'Council', attempts: 3, errors: ['boom'] }) },
    ],
    sendLivestreamMatcherFailingAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendLivestreamMatcherFailingAlert([{ ...meeting, failures: 3, error: 'boom' }]) },
    ],
    sendLivestreamMultipleMeetingsAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendLivestreamMultipleMeetingsAlert({ ...city, channelUrl: 'https://video.test/c', meetings: [{ meetingId: 'm-1', meetingName: 'Council' }], reasoning: 'two meetings' }) },
    ],
    sendReviewStatusAlert: [
        {
            when: 'always', category: 'operations', send: () => discord.sendReviewStatusAlert({
                transcripts: 0, leftMs: 0, overdue: 0, dueToday: 0, reviewers: [],
                unassigned: { transcripts: 0, leftMs: 0 }, yesterday: { newMs: 0, reviewedMs: 0 },
            }),
        },
    ],
    sendAgendaReadingAlert: [
        { when: 'always', category: 'todo', send: () => discord.sendAgendaReadingAlert({ ...meeting, problems: ['two meetings'] }) },
    ],
};

const CASES = Object.entries(ALERTS).flatMap(([name, cases]) => cases.map((alertCase) => ({ name, ...alertCase })));

describe('the channel of each alert', () => {
    it.each(CATEGORIES)('%s reads the variable that has its name', (category) => {
        expect(ALERT_WEBHOOKS[category]).toBe(variableOf(category));
    });

    it.each(CASES)('$name, $when: $category', async ({ category, send }) => {
        await send();
        expect(postedTo()).toEqual([webhookOf(category)]);
    });

    it.each(CASES)('$name, $when: the shared webhook, when no category has its own', async ({ send }) => {
        for (const category of CATEGORIES) mockEnv[variableOf(category)] = undefined;
        await send();
        expect(postedTo()).toEqual([SHARED_WEBHOOK]);
    });

    it('sends an error to the category that the caller names', async () => {
        await sendErrorAdminAlert({ category: 'infra', source: 'Search', error: 'boom' });
        await sendErrorAdminAlert({ category: 'todo', source: 'Pasted agenda', error: 'boom' });
        expect(postedTo()).toEqual([webhookOf('infra'), webhookOf('todo')]);
    });

    it('uses the shared webhook only for the category that has none', async () => {
        mockEnv.DISCORD_WEBHOOK_URL_TODO = undefined;
        await task('failed')();
        await task('completed')();
        expect(postedTo()).toEqual([SHARED_WEBHOOK, webhookOf('tasks')]);
    });

    it('sends nothing for a category with no webhook when there is no shared one', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        mockEnv.DISCORD_WEBHOOK_URL = undefined;
        mockEnv.DISCORD_WEBHOOK_URL_TODO = undefined;
        await task('failed')();
        await task('completed')();
        expect(postedTo()).toEqual([webhookOf('tasks')]);
        log.mockRestore();
    });

    it('does not compile without a category', () => {
        // Never called: `tsc --project tsconfig.jest.json` fails here when the
        // category stops being required, because the directives then hide nothing.
        const withoutCategory = () => {
            // @ts-expect-error an alert must name its category
            void sendAdminAlert({ title: '', description: '', color: 0, fields: [] });
            // @ts-expect-error an error alert must name its category
            void sendErrorAdminAlert({ source: '', error: '' });
        };
        expect(withoutCategory).toBeInstanceOf(Function);
    });
});

describe('the colour of a completed pollDecisions batch', () => {
    const RED = 0xff0000;
    const ORANGE = 0xf39c12;
    const GREEN = 0x00ff00;

    it.each([
        { when: 'a poll failed', totals: { failedCount: 1, totalUnplaced: 1 }, category: 'todo', color: RED },
        { when: 'one document has no subject', totals: { totalUnplaced: 1 }, category: 'todo', color: ORANGE },
        { when: 'a decision is in conflict', totals: { totalConflicts: 1 }, category: 'todo', color: ORANGE },
        { when: 'a linked decision was not read', totals: { totalUnread: 1 }, category: 'todo', color: ORANGE },
        { when: 'subjects have no decision yet', totals: { totalUnmatchedSubjects: 4 }, category: 'tasks', color: GREEN },
        { when: 'it linked decisions', totals: { totalMatches: 2 }, category: 'tasks', color: GREEN },
    ] as const)('agrees with the channel when $when', async ({ totals, category, color }) => {
        await batchCompleted(totals)();
        expect(postedTo()).toEqual([webhookOf(category)]);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).embeds[0].color).toBe(color);
    });
});
