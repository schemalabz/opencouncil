/** @jest-environment node */
// Which Discord channel each alert reaches (#1199), and the log line that it
// leaves. The alerts that other modules build on sendAdminAlert,
// sendErrorAdminAlert and reportFailure name their category, kind and subject
// in the tests of those modules.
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
let logged: string[];
const postedTo = (): string[] => fetchMock.mock.calls.map(([url]) => url);

beforeEach(() => {
    logged = [];
    for (const level of ['log', 'error'] as const) {
        jest.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.join(' ')); });
    }
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
    Object.assign(mockEnv, {
        NEXTAUTH_URL: 'https://opencouncil.gr',
        DISCORD_WEBHOOK_URL: SHARED_WEBHOOK,
        ...Object.fromEntries(CATEGORIES.map((category) => [variableOf(category), webhookOf(category)])),
    });
});

afterEach(() => jest.restoreAllMocks());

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
    discord.sendPollDecisionsBatchStartedAlert({ dispatchedCount: 2, skippedCount: 0, meetings: [{ cityId: 'chania', meetingId: 'm-9' }, { cityId: 'athens', meetingId: 'm-1' }], errors });

const polled = { status: 'succeeded' as const, matches: 0, reassignments: 0, conflicts: 0, extractions: 0, unplaced: 0, suggested: 0, unmatchedSubjects: 0, readIssues: 0, unread: 0 };

/** A batch of two meetings. The first one, chania/m-9, has what the case is about. */
const batchCompleted = (meeting: Partial<typeof polled> | { status: 'failed' }, second: { conflicts: number } = { conflicts: 0 }) => () => {
    const result = { ...polled, ...meeting };
    return discord.sendPollDecisionsBatchCompletedAlert({
        succeededCount: result.status === 'failed' ? 1 : 2, failedCount: result.status === 'failed' ? 1 : 0,
        totalMatches: result.matches, totalReassignments: 0, totalConflicts: result.conflicts + second.conflicts, totalExtractions: 0,
        totalUnplaced: result.unplaced, totalSuggested: 0, totalUnmatchedSubjects: result.unmatchedSubjects, totalReadIssues: 0, totalUnread: result.unread,
        meetingBreakdown: [{ cityId: 'chania', meetingId: 'm-9', ...result }, { cityId: 'athens', meetingId: 'm-1', ...polled, ...second }],
    });
};

type SendFunction = Extract<keyof typeof discord, `send${string}`>;

/**
 * Every alert of discord.ts. A new one does not compile until it is here with
 * its category, and with the kind and the subject of its log line.
 */
const ALERTS: Record<SendFunction, { when: string; category: AlertCategory; logged: string; send: () => Promise<void> }[]> = {
    sendMeetingCreatedAdminAlert: [
        { when: 'always', category: 'tasks', logged: 'meeting-added athens/m-1', send: () => discord.sendMeetingCreatedAdminAlert({ ...meeting, meetingDate: new Date('2026-12-30T10:00:00Z') }) },
    ],
    sendTaskAdminAlert: [
        { when: 'the task started', category: 'tasks', logged: 'task-started athens/m-1/summarize', send: task('started') },
        { when: 'the task completed', category: 'tasks', logged: 'task-completed athens/m-1/summarize', send: task('completed') },
        { when: 'the task completed and a person must start the next step', category: 'todo', logged: 'task-completed athens/m-1/summarize', send: task('completed', true) },
        { when: 'the task failed', category: 'todo', logged: 'task-failed athens/m-1/summarize', send: task('failed') },
    ],
    sendUserOnboardedAdminAlert: [
        { when: 'always', category: 'growth', logged: 'user-onboarded athens', send: () => discord.sendUserOnboardedAdminAlert({ ...city, onboardingSource: 'petition' }) },
    ],
    sendPersonClaimedAdminAlert: [
        { when: 'always', category: 'growth', logged: 'person-claimed athens', send: () => discord.sendPersonClaimedAdminAlert({ ...city, personName: 'Fictional Person' }) },
    ],
    sendAccountDeletedAdminAlert: [
        { when: 'always', category: 'growth', logged: 'account-deleted -', send: () => discord.sendAccountDeletedAdminAlert({ deletedBy: 'self', roles: [{ role: 'admin', scope: 'Athens' }] }) },
    ],
    sendPetitionReceivedAdminAlert: [
        { when: 'always', category: 'growth', logged: 'petition-received athens', send: () => discord.sendPetitionReceivedAdminAlert({ ...city, isResident: true, isCitizen: true }) },
    ],
    sendNotificationSignupAdminAlert: [
        { when: 'always', category: 'growth', logged: 'notification-signup athens', send: () => discord.sendNotificationSignupAdminAlert({ ...city, locationCount: 1, topicCount: 2 }) },
    ],
    sendNotificationsCreatedAdminAlert: [
        { when: 'they went out at once', category: 'tasks', logged: 'notifications-created athens/m-1/beforeMeeting', send: notificationsCreated(true) },
        { when: 'they wait for approval', category: 'todo', logged: 'notifications-created athens/m-1/beforeMeeting', send: notificationsCreated(false) },
    ],
    sendNotificationsFailedAdminAlert: [
        { when: 'always', category: 'todo', logged: 'notifications-not-created athens/m-1/release', send: () => discord.sendNotificationsFailedAdminAlert({ cityId: 'athens', meetingId: 'm-1', notificationType: 'release', error: 'boom' }) },
    ],
    sendNotificationsSentAdminAlert: [
        { when: 'every send worked', category: 'tasks', logged: 'notifications-sent athens/m-1', send: notificationsSent(0) },
        { when: 'a send failed', category: 'todo', logged: 'notifications-sent athens/m-1', send: notificationsSent(1) },
    ],
    sendHumanReviewCompletedAdminAlert: [
        {
            when: 'always', category: 'tasks', logged: 'review-completed athens/m-1', send: () => discord.sendHumanReviewCompletedAdminAlert({
                ...meeting,
                primaryReviewer: { userId: 'u-1', userName: 'Fictional Reviewer', userEmail: 'reviewer@example.org', editCount: 1 },
                secondaryReviewers: [], editCount: 1, totalUtterances: 10, estimatedReviewTimeMs: 60_000, totalReviewTimeMs: 60_000,
                sessionDurations: [60_000], sessionReviewerIds: ['u-1'], meetingDurationMs: 60_000, reviewEfficiency: 1,
            }),
        },
    ],
    sendDocumentSentAdminAlert: [
        { when: 'the document is complete', category: 'tasks', logged: 'document-sent athens/m-1/minutes', send: documentSent(0) },
        { when: 'a subject has no decision', category: 'todo', logged: 'document-sent athens/m-1/minutes', send: documentSent(1) },
    ],
    sendPollDecisionsBatchStartedAlert: [
        { when: 'every poll was dispatched', category: 'tasks', logged: 'decision-polls-started athens/m-1,chania/m-9', send: batchStarted([]) },
        { when: 'two dispatches failed', category: 'todo', logged: 'decision-polls-started athens/m-2,chania/m-3', send: batchStarted([{ cityId: 'chania', meetingId: 'm-3', error: 'boom' }, { cityId: 'athens', meetingId: 'm-2', error: 'boom' }]) },
    ],
    sendPollDecisionsBatchCompletedAlert: [
        { when: 'it linked decisions', category: 'tasks', logged: 'decision-polls-completed athens/m-1,chania/m-9', send: batchCompleted({ matches: 2 }) },
        { when: 'subjects have no decision yet', category: 'tasks', logged: 'decision-polls-completed athens/m-1,chania/m-9', send: batchCompleted({ unmatchedSubjects: 4 }) },
        { when: 'a poll failed', category: 'todo', logged: 'decision-polls-completed chania/m-9', send: batchCompleted({ status: 'failed' }) },
        { when: 'a document has no subject', category: 'todo', logged: 'decision-polls-completed chania/m-9', send: batchCompleted({ unplaced: 1 }) },
        { when: 'a decision is in conflict', category: 'todo', logged: 'decision-polls-completed chania/m-9', send: batchCompleted({ conflicts: 1 }) },
        { when: 'a linked decision was not read', category: 'todo', logged: 'decision-polls-completed chania/m-9', send: batchCompleted({ unread: 1 }) },
        { when: 'both meetings wait for a person', category: 'todo', logged: 'decision-polls-completed athens/m-1,chania/m-9', send: batchCompleted({ unplaced: 1 }, { conflicts: 1 }) },
    ],
    sendMinutesHeldForReadingAlert: [
        { when: 'always', category: 'todo', logged: 'minutes-held athens/m-1,chania/m-9', send: () => discord.sendMinutesHeldForReadingAlert([{ cityId: 'chania', meetingId: 'm-9', unread: 2 }, { cityId: 'athens', meetingId: 'm-1', unread: 1 }]) },
    ],
    sendDocumentSendFailedAdminAlert: [
        { when: 'always', category: 'todo', logged: 'document-send-failed athens/m-1/minutes', send: () => discord.sendDocumentSendFailedAdminAlert({ document: 'minutes', cityId: 'athens', meetingId: 'm-1', error: 'boom' }) },
    ],
    sendLivestreamMatchedAlert: [
        { when: 'always', category: 'tasks', logged: 'livestream-matched athens/m-1', send: () => discord.sendLivestreamMatchedAlert({ ...meeting, videoUrl: 'https://video.test/1', videoTitle: 'Council', confidence: 0.9, reasoning: 'same date' }) },
    ],
    sendLivestreamRetriesExhaustedAlert: [
        { when: 'always', category: 'todo', logged: 'livestream-attempts-used-up athens/m-1', send: () => discord.sendLivestreamRetriesExhaustedAlert({ ...meeting, videoUrl: 'https://video.test/1', videoTitle: 'Council', attempts: 3, errors: ['boom'] }) },
    ],
    sendLivestreamMatcherFailingAlert: [
        { when: 'always', category: 'todo', logged: 'livestream-matcher-failing athens/m-1,chania/m-9', send: () => discord.sendLivestreamMatcherFailingAlert([{ cityId: 'chania', cityName: 'Chania', meetingId: 'm-9', meetingName: 'Council', failures: 3, error: 'boom' }, { ...meeting, failures: 3, error: 'boom' }]) },
    ],
    sendLivestreamMultipleMeetingsAlert: [
        { when: 'always', category: 'todo', logged: 'livestream-needs-person athens/m-1,athens/m-2', send: () => discord.sendLivestreamMultipleMeetingsAlert({ ...city, channelUrl: 'https://video.test/c', meetings: [{ meetingId: 'm-2', meetingName: 'Council' }, { meetingId: 'm-1', meetingName: 'Accountability' }], reasoning: 'two meetings' }) },
    ],
    sendReviewStatusAlert: [
        {
            when: 'always', category: 'operations', logged: 'review-status -', send: () => discord.sendReviewStatusAlert({
                transcripts: 0, leftMs: 0, overdue: 0, dueToday: 0, reviewers: [],
                unassigned: { transcripts: 0, leftMs: 0 }, yesterday: { newMs: 0, reviewedMs: 0 },
            }),
        },
    ],
    sendAgendaReadingAlert: [
        { when: 'always', category: 'todo', logged: 'agenda-needs-look athens/m-1', send: () => discord.sendAgendaReadingAlert({ ...meeting, problems: ['two meetings'] }) },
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

    // The whole line and nothing beside it, so no title, name or address of the alert is in the log.
    it.each(CASES)('$name, $when: leaves one log line', async ({ category, logged: name, send }) => {
        const [kind, subject] = name.split(' ');
        await send();
        expect(logged).toEqual([`[alert] category=${category} kind=${kind} subject=${subject} result=sent`]);
    });

    it.each(CASES)('$name, $when: the shared webhook, when no category has its own', async ({ send }) => {
        for (const category of CATEGORIES) mockEnv[variableOf(category)] = undefined;
        await send();
        expect(postedTo()).toEqual([SHARED_WEBHOOK]);
    });

    it('sends an error to the category that the caller names', async () => {
        await sendErrorAdminAlert({ category: 'infra', kind: 'search-failed', subject: null, source: 'Search', error: 'boom' });
        await sendErrorAdminAlert({ category: 'todo', kind: 'agenda-text-failed', subject: null, source: 'Pasted agenda', error: 'boom' });
        expect(postedTo()).toEqual([webhookOf('infra'), webhookOf('todo')]);
    });

    it('logs the kind and the subject of an error, and neither its text nor its context', async () => {
        await sendErrorAdminAlert({
            category: 'infra', kind: 'search-failed', subject: 'Related subjects', source: 'canary source',
            error: 'canary error', context: { query: 'canary query' }, host: 'canary.example',
        });
        expect(fetchMock.mock.calls[0][1].body).toContain('canary query');
        expect(logged).toEqual(['[alert] category=infra kind=search-failed subject=Related_subjects result=sent']);
    });

    it('keeps the kind and the subject out of the message', async () => {
        await task('failed')();
        const [embed] = JSON.parse(fetchMock.mock.calls[0][1].body).embeds;
        expect(Object.keys(embed).sort()).toEqual(['color', 'description', 'fields', 'footer', 'timestamp', 'title']);
    });

    it('uses the shared webhook only for the category that has none', async () => {
        mockEnv.DISCORD_WEBHOOK_URL_TODO = undefined;
        await task('failed')();
        await task('completed')();
        expect(postedTo()).toEqual([SHARED_WEBHOOK, webhookOf('tasks')]);
    });

    it('sends nothing for a category with no webhook when there is no shared one', async () => {
        mockEnv.DISCORD_WEBHOOK_URL = undefined;
        mockEnv.DISCORD_WEBHOOK_URL_TODO = undefined;
        await task('failed')();
        await task('completed')();
        expect(postedTo()).toEqual([webhookOf('tasks')]);
        expect(logged[0]).toBe('[alert] category=todo kind=task-failed subject=athens/m-1/summarize result=no-webhook');
    });

    it('does not compile without a category, a kind and a subject', () => {
        // Never called: `tsc --project tsconfig.jest.json` fails here when one of
        // them stops being required, because the directives then hide nothing.
        const alert = { title: '', description: '', color: 0, fields: [] };
        const error = { source: '', error: '' };
        const freeText: string = 'the text of an alert';
        const incomplete = () => {
            // @ts-expect-error an alert must name its category
            void sendAdminAlert({ kind: 'task-failed', subject: null, ...alert });
            // @ts-expect-error an alert must name its kind
            void sendAdminAlert({ category: 'infra', subject: null, ...alert });
            // @ts-expect-error an alert must name its subject, or say that it has none
            void sendAdminAlert({ category: 'infra', kind: 'task-failed', ...alert });
            // @ts-expect-error a kind comes from the list
            void sendAdminAlert({ category: 'infra', kind: freeText, subject: null, ...alert });
            // @ts-expect-error an error alert must name its category
            void sendErrorAdminAlert({ kind: 'request-error', subject: null, ...error });
            // @ts-expect-error an error alert must name its kind
            void sendErrorAdminAlert({ category: 'infra', subject: null, ...error });
        };
        expect(incomplete).toBeInstanceOf(Function);
    });
});

describe('the colour of a completed pollDecisions batch', () => {
    const RED = 0xff0000;
    const ORANGE = 0xf39c12;
    const GREEN = 0x00ff00;

    it.each([
        { when: 'a poll failed', result: { status: 'failed', unplaced: 1 }, category: 'todo', color: RED },
        { when: 'one document has no subject', result: { unplaced: 1 }, category: 'todo', color: ORANGE },
        { when: 'a decision is in conflict', result: { conflicts: 1 }, category: 'todo', color: ORANGE },
        { when: 'a linked decision was not read', result: { unread: 1 }, category: 'todo', color: ORANGE },
        { when: 'subjects have no decision yet', result: { unmatchedSubjects: 4 }, category: 'tasks', color: GREEN },
        { when: 'it linked decisions', result: { matches: 2 }, category: 'tasks', color: GREEN },
    ] as const)('agrees with the channel when $when', async ({ result, category, color }) => {
        await batchCompleted(result)();
        expect(postedTo()).toEqual([webhookOf(category)]);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).embeds[0].color).toBe(color);
    });
});
