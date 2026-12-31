/** @jest-environment node */

/**
 * The per-subject entry point behind the "search for a decision" button.
 * It rejected every out-of-agenda subject until this test existed: the button
 * appeared on 460 production pages and the action refused all of them, and the
 * client swallowed the error, so only a Discord alert reported it. The
 * predicate has its own unit tests — this one covers the lookup, the select,
 * and the dispatch that carry the decision to the poller.
 */

const mockSubjectFindUnique = jest.fn();
const mockTaskStatusFindFirst = jest.fn().mockResolvedValue(null);
const mockCouncilMeetingFindUnique = jest.fn();
const mockStartTask = jest.fn().mockResolvedValue({ id: 'task-1' });

jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: {
        subject: {
            findUnique: (...args: unknown[]) => mockSubjectFindUnique(...args),
            findMany: jest.fn().mockResolvedValue([]),
            update: jest.fn(),
            updateMany: jest.fn(),
        },
        taskStatus: {
            findFirst: (...args: unknown[]) => mockTaskStatusFindFirst(...args),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
        },
        councilMeeting: { findUnique: (...args: unknown[]) => mockCouncilMeetingFindUnique(...args) },
        utterance: { groupBy: jest.fn().mockResolvedValue([]) },
        decision: { findMany: jest.fn().mockResolvedValue([]) },
        decisionCandidate: { findMany: jest.fn().mockResolvedValue([]) },
        $transaction: jest.fn(),
    },
}));
jest.mock('@/env.mjs', () => ({ env: { NEXTAUTH_URL: 'http://test', TASK_API_URL: 'http://test', TASK_API_KEY: 'key' } }));
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
const mockReadsDrafts = jest.fn();
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: jest.fn(),
    withRight: jest.fn(),
    getCurrentUser: jest.fn(),
    hasRight: (...args: unknown[]) => mockReadsDrafts(...args),
}));
const mockBudget = jest.fn();
const mockClientClaim = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({
    claimSharedBudget: (...args: unknown[]) => mockBudget(...args),
    claimClientWorkAt: (...args: unknown[]) => mockClientClaim(...args),
}));
jest.mock('@/lib/discord', () => ({
    sendTaskAdminAlert: jest.fn(),
    sendPollDecisionsBatchStartedAlert: jest.fn(),
    sendPollDecisionsBatchCompletedAlert: jest.fn(),
}));
// The window of the alerts: open once per key, as Valkey would answer.
const mockAlertWindows = new Set<string>();
jest.mock('@/lib/cache/alertWindow', () => ({
    claimAlertWindow: async (key: string) => {
        if (mockAlertWindows.has(key)) return false;
        mockAlertWindows.add(key);
        return true;
    },
}));
const mockErrorAlert = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/discord-core', () => ({
    sendAdminAlert: jest.fn(),
    sendErrorAdminAlert: (...args: unknown[]) => mockErrorAlert(...args),
}));
jest.mock('@/lib/tasks/registry', () => ({ taskHandlers: {}, taskTerminalHooks: {} }));
// The poll callback sends the documents that are ready; these tests read the poll request only.
jest.mock('@/lib/documents/automatic', () => ({ sendReadyDocuments: jest.fn() }));
jest.mock('@/lib/tasks/tasks', () => ({ startTask: (...args: unknown[]) => mockStartTask(...args) }));
jest.mock('@/lib/db/people', () => ({ getPeopleForMeeting: jest.fn().mockResolvedValue([]) }));

import { requestPollDecisionForSubject } from '@/lib/tasks/pollDecisions';

const CITY_ID = 'vrilissia';
const MEETING_ID = 'meeting-1';
/** The network address of the reader, as clientIp names it. */
const CLIENT = '203.0.113.50';

/** The subject the production alert came from: urgent, approved, no index. */
const OUT_OF_AGENDA_SUBJECT = {
    id: 'subject-1',
    name: 'Εδαφόπλακα ΟΤ 61 - πρακτικό επιτροπής',
    agendaItemTitle: null,
    agendaItemIndex: null,
    nonAgendaReason: 'outOfAgenda',
    withdrawn: false,
    cityId: CITY_ID,
    councilMeetingId: MEETING_ID,
    councilMeeting: {
        kind: 'ordinary',
        continuationOf: null,
        administrativeBody: { tier: 'primary' },
        released: true,
        scheduleStatus: 'scheduled',
        city: { diavgeiaUid: 'uid-1' },
    },
};
const inMeeting = (meeting: Record<string, unknown>) => ({
    ...OUT_OF_AGENDA_SUBJECT,
    councilMeeting: { ...OUT_OF_AGENDA_SUBJECT.councilMeeting, ...meeting },
});

function meetingWith(subjects: Array<Record<string, unknown>>) {
    return {
        id: MEETING_ID,
        cityId: CITY_ID,
        dateTime: new Date('2026-09-16T18:00:00Z'),
        scheduleStatus: 'scheduled',
        kind: 'ordinary',
        continuationOf: null,
        city: { diavgeiaUid: 'uid-1', timezone: 'Europe/Athens' },
        administrativeBody: { id: 'body-1', name: 'Δημοτική Επιτροπή', type: 'committee', diavgeiaUnitIds: [] },
        subjects: subjects.map(s => ({ ...s, discussedIn: null, decision: null })),
    };
}

describe('requestPollDecisionForSubject', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockTaskStatusFindFirst.mockResolvedValue(null);
        mockStartTask.mockResolvedValue({ id: 'task-1' });
        mockCouncilMeetingFindUnique.mockResolvedValue(meetingWith([OUT_OF_AGENDA_SUBJECT]));
        mockReadsDrafts.mockResolvedValue(false);
        mockBudget.mockResolvedValue({ ok: true });
        mockClientClaim.mockResolvedValue({ ok: true });
        mockAlertWindows.clear();
    });

    // The button needs no session, and each poll is a job on the task server.
    describe('as a public entry point', () => {
        beforeEach(() => mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT));

        it('counts a poll that a reader starts against the client, then against the budget of the day', async () => {
            await requestPollDecisionForSubject('subject-1', CLIENT);

            expect(mockClientClaim).toHaveBeenCalledWith('decision-poll', CLIENT);
            expect(mockBudget).toHaveBeenCalledWith('decision-poll');
            expect(mockClientClaim.mock.invocationCallOrder[0]).toBeLessThan(mockBudget.mock.invocationCallOrder[0]);
        });

        it('starts nothing once the budget of the day is spent', async () => {
            mockBudget.mockResolvedValue({ ok: false, retryAfterMs: 1000 });

            expect(await requestPollDecisionForSubject('subject-1', CLIENT)).toEqual({ status: 'refused' });
            expect(mockStartTask).not.toHaveBeenCalled();
        });

        // A client past its cap must not use up the budget that readers share.
        it('refuses a job start of a client past its cap, without a unit of the budget of the day', async () => {
            mockClientClaim.mockResolvedValue({ ok: false, retryAfterMs: 1000 });

            expect(await requestPollDecisionForSubject('subject-1', CLIENT)).toEqual({ status: 'refused' });
            expect(mockBudget).not.toHaveBeenCalled();
            expect(mockStartTask).not.toHaveBeenCalled();
        });

        // A poll that is already running costs nothing more, so it must not
        // use up the cap of the client or the budget.
        it('joins a running poll without counting it', async () => {
            mockTaskStatusFindFirst.mockResolvedValue({ id: 'task-0' });

            expect(await requestPollDecisionForSubject('subject-1', CLIENT)).toMatchObject({ status: 'already_running', taskId: 'task-0' });
            expect(mockClientClaim).not.toHaveBeenCalled();
            expect(mockBudget).not.toHaveBeenCalled();
        });

        it('gives a client past its cap the running poll that it joins', async () => {
            mockTaskStatusFindFirst.mockResolvedValue({ id: 'task-0' });
            mockClientClaim.mockResolvedValue({ ok: false, retryAfterMs: 1000 });

            expect(await requestPollDecisionForSubject('subject-1', CLIENT)).toMatchObject({ status: 'already_running', taskId: 'task-0' });
        });

        it.each([['an id of no subject', 'no-such-subject'], ['an empty id', '']])('refuses %s, and counts nothing', async (_what, id) => {
            mockSubjectFindUnique.mockResolvedValue(null);

            await expect(requestPollDecisionForSubject(id, CLIENT)).resolves.toEqual({ status: 'refused' });
            expect(mockClientClaim).not.toHaveBeenCalled();
            expect(mockBudget).not.toHaveBeenCalled();
        });

        // Anyone can send a subject id. The page of an unreleased meeting
        // shows the button to its editors only.
        it('starts nothing for a subject that the caller may not see', async () => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting({ released: false }));

            expect(await requestPollDecisionForSubject('subject-1', CLIENT)).toEqual({ status: 'refused' });
            expect(mockReadsDrafts).toHaveBeenCalledWith('drafts.read', { cityId: CITY_ID, councilMeetingId: MEETING_ID });
            expect(mockStartTask).not.toHaveBeenCalled();
            expect(mockClientClaim).not.toHaveBeenCalled();
            expect(mockBudget).not.toHaveBeenCalled();
        });

        it('polls an unreleased meeting for its editor', async () => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting({ released: false }));
            mockReadsDrafts.mockResolvedValue(true);

            expect(await requestPollDecisionForSubject('subject-1', CLIENT)).toMatchObject({ status: 'requested' });
        });

        // The page shows a released meeting to every reader, whatever the
        // status of its municipality, so the button must work there.
        it('asks nobody for rights on a released meeting', async () => {
            await requestPollDecisionForSubject('subject-1', CLIENT);

            expect(mockReadsDrafts).not.toHaveBeenCalled();
        });

        // The poll itself refuses these meetings. A click that can start
        // nothing must not use up the budget that readers share.
        it.each([
            ['a meeting that did not take place', { scheduleStatus: 'postponed' }],
            ['a municipality with no Diavgeia id', { city: { diavgeiaUid: null } }],
        ])('counts nothing for %s', async (_what, meeting) => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting(meeting));

            await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
            expect(mockClientClaim).not.toHaveBeenCalled();
            expect(mockBudget).not.toHaveBeenCalled();
            expect(mockStartTask).not.toHaveBeenCalled();
        });
    });

    // Every error that a Server Action throws is one alert (onRequestError),
    // so a subject that can start no poll is a refusal, as the others are.
    // The team still hears that the page offered a button that can start
    // nothing, once in a window for each reason.
    describe('a subject that can start no poll', () => {
        const NO_POLL: Array<[string, Record<string, unknown> | null, RegExp, string]> = [
            ['an id of no subject', null, /No subject has this id/, 'no-subject'],
            ['a withdrawn subject', { ...OUT_OF_AGENDA_SUBJECT, withdrawn: true }, /not eligible for decisions/, 'not-eligible'],
            ['a meeting that takes no decisions', inMeeting({ administrativeBody: { tier: 'secondary' } }), /takes no decisions/, 'takes-no-decisions'],
            ['a meeting that did not take place', inMeeting({ scheduleStatus: 'cancelled' }), /did not take place/, 'did-not-take-place'],
            ['a municipality with no Diavgeia id', inMeeting({ city: { diavgeiaUid: null } }), /Diavgeia UID/, 'no-diavgeia-uid'],
        ];

        it.each(NO_POLL)('answers refused for %s, and alerts the team once', async (_what, subject, message, reason) => {
            mockSubjectFindUnique.mockResolvedValue(subject);

            await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
            expect(mockErrorAlert).toHaveBeenCalledTimes(1);
            expect(mockErrorAlert.mock.calls[0][0].error).toMatch(message);
            // The log line gets the reason, never the id that the caller sent.
            expect(mockErrorAlert.mock.calls[0][0]).toMatchObject({ category: 'infra', kind: 'decision-poll-refused', subject: reason });
            expect(mockTaskStatusFindFirst).not.toHaveBeenCalled();
            expect(mockClientClaim).not.toHaveBeenCalled();
            expect(mockBudget).not.toHaveBeenCalled();
            expect(mockStartTask).not.toHaveBeenCalled();
        });

        it('sends one alert for many such requests', async () => {
            mockSubjectFindUnique.mockResolvedValue(null);

            for (let call = 0; call < 30; call++) {
                await expect(requestPollDecisionForSubject(`no-such-subject-${call}`, CLIENT)).resolves.toEqual({ status: 'refused' });
            }
            expect(mockErrorAlert).toHaveBeenCalledTimes(1);
        });

        // A flood of made-up ids must not hide the alert of a button that
        // the page offers for a meeting that did not take place.
        it('gives each reason its own window', async () => {
            for (const [, subject] of NO_POLL) {
                mockSubjectFindUnique.mockResolvedValue(subject);
                await requestPollDecisionForSubject('subject-1', CLIENT);
                await requestPollDecisionForSubject('subject-1', CLIENT);
            }

            expect(mockErrorAlert).toHaveBeenCalledTimes(NO_POLL.length);
        });

        // Anyone can send a subject id, so the answer must not tell a subject
        // that the caller may not see from one that can start no poll.
        it('gives the answer that a subject the caller may not see gets', async () => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting({ released: false }));
            const unseen = await requestPollDecisionForSubject('subject-1', CLIENT);
            mockSubjectFindUnique.mockResolvedValue(null);
            const none = await requestPollDecisionForSubject('subject-1', CLIENT);

            expect(none).toEqual(unseen);
        });

        // The id comes from the caller. An id that names no subject goes
        // neither into the channel of the team nor into the log.
        it('repeats no part of an id that names no subject', async () => {
            mockSubjectFindUnique.mockResolvedValue(null);
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => { });
            const id = '[Open](https://example.invalid/x)\nforged line';

            await expect(requestPollDecisionForSubject(id, CLIENT)).resolves.toEqual({ status: 'refused' });

            expect(mockErrorAlert).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(mockErrorAlert.mock.calls)).not.toContain('example.invalid');
            expect(JSON.stringify(warn.mock.calls)).not.toContain('example.invalid');
            expect(JSON.stringify(warn.mock.calls)).not.toContain('forged line');
            warn.mockRestore();
        });

        // A local run keeps out of the channel of the team, as the alert of a
        // thrown Server Action did (onRequestError).
        it('sends no alert from a development run', async () => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting({ scheduleStatus: 'cancelled' }));
            const env = process.env as Record<string, string | undefined>;
            const saved = env.NODE_ENV;
            env.NODE_ENV = 'development';
            try {
                await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
            } finally {
                env.NODE_ENV = saved;
            }

            expect(mockErrorAlert).not.toHaveBeenCalled();
        });

        it('still answers refused when the alert fails', async () => {
            mockSubjectFindUnique.mockResolvedValue(null);
            mockErrorAlert.mockRejectedValueOnce(new Error('Discord is down'));

            await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
        });
    });

    it('polls for an out-of-agenda subject, and sends it to the matcher', async () => {
        mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT);

        const result = await requestPollDecisionForSubject('subject-1', CLIENT);

        expect(result).toEqual({
            status: 'requested',
            taskId: 'task-1',
            cityId: CITY_ID,
            meetingId: MEETING_ID,
        });

        expect(mockStartTask).toHaveBeenCalledTimes(1);
        const [taskType, body] = mockStartTask.mock.calls[0];
        expect(taskType).toBe('pollDecisions');
        const sent = (body as { subjects: Array<Record<string, unknown>> }).subjects;
        expect(sent.map(s => s.subjectId)).toEqual(['subject-1']);
    });

    it('reads the fields the eligibility rule needs', async () => {
        mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT);

        await requestPollDecisionForSubject('subject-1', CLIENT);

        const { select } = mockSubjectFindUnique.mock.calls[0][0];
        expect(select).toMatchObject({
            agendaItemIndex: true, nonAgendaReason: true, withdrawn: true,
            councilMeeting: { select: { kind: true, continuationOf: { select: { kind: true } }, administrativeBody: { select: { tier: true } } } },
        });
    });

    // A meeting that takes no decisions: a secondary body's (#829), or a
    // λογοδοσία. The refusal happens before any task row is read or written,
    // so the button cannot start a poll.
    it.each([
        ['a secondary body', { kind: 'ordinary', continuationOf: null, administrativeBody: { tier: 'secondary' } }],
        ['a λογοδοσία', { kind: 'accountability', continuationOf: null, administrativeBody: { tier: 'primary' } }],
    ])('refuses a subject of %s before it looks for a running task', async (_name, councilMeeting) => {
        mockSubjectFindUnique.mockResolvedValue({ ...OUT_OF_AGENDA_SUBJECT, councilMeeting });

        await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
        expect(mockTaskStatusFindFirst).not.toHaveBeenCalled();
        expect(mockStartTask).not.toHaveBeenCalled();
    });

    it('refuses a withdrawn out-of-agenda subject, which the body rejected as urgent', async () => {
        mockSubjectFindUnique.mockResolvedValue({ ...OUT_OF_AGENDA_SUBJECT, withdrawn: true });

        await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
        expect(mockStartTask).not.toHaveBeenCalled();
    });

    it('refuses a before-agenda subject that carries an agenda index', async () => {
        mockSubjectFindUnique.mockResolvedValue({
            ...OUT_OF_AGENDA_SUBJECT,
            agendaItemIndex: 3,
            nonAgendaReason: 'beforeAgenda',
        });

        await expect(requestPollDecisionForSubject('subject-1', CLIENT)).resolves.toEqual({ status: 'refused' });
        expect(mockStartTask).not.toHaveBeenCalled();
    });

    it('names the failing fields in the alert, so the alert does not need a query', async () => {
        mockSubjectFindUnique.mockResolvedValue({ ...OUT_OF_AGENDA_SUBJECT, withdrawn: true });

        await requestPollDecisionForSubject('subject-1', CLIENT);

        expect(mockErrorAlert.mock.calls[0][0].error).toContain('nonAgendaReason=outOfAgenda, withdrawn=true');
        expect(mockErrorAlert.mock.calls[0][0].context).toMatchObject({ subjectId: 'subject-1' });
    });

    it('does not start a second task while one is already running, however long it has run', async () => {
        mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT);
        mockTaskStatusFindFirst.mockResolvedValue({ id: 'task-running' });

        const result = await requestPollDecisionForSubject('subject-1', CLIENT);

        // A Diavgeia scan plus extraction outlives any short window, so the
        // in-flight check must not be time-bounded.
        const where = mockTaskStatusFindFirst.mock.calls[0][0].where;
        expect(where).not.toHaveProperty('createdAt');

        expect(result).toEqual({
            status: 'already_running',
            taskId: 'task-running',
            cityId: CITY_ID,
            meetingId: MEETING_ID,
        });
        expect(mockStartTask).not.toHaveBeenCalled();
    });
});
