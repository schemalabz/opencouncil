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
const mockIsEditor = jest.fn();
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: jest.fn(),
    getCurrentUser: jest.fn(),
    isUserAuthorizedToEdit: (...args: unknown[]) => mockIsEditor(...args),
}));
const mockBudget = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: (...args: unknown[]) => mockBudget(...args) }));
jest.mock('@/lib/discord', () => ({
    sendTaskAdminAlert: jest.fn(),
    sendPollDecisionsBatchStartedAlert: jest.fn(),
    sendPollDecisionsBatchCompletedAlert: jest.fn(),
}));
jest.mock('@/lib/tasks/registry', () => ({ taskHandlers: {}, taskTerminalHooks: {} }));
// The poll callback sends the documents that are ready; these tests read the poll request only.
jest.mock('@/lib/documents/automatic', () => ({ sendReadyDocuments: jest.fn() }));
jest.mock('@/lib/tasks/tasks', () => ({ startTask: (...args: unknown[]) => mockStartTask(...args) }));
jest.mock('@/lib/db/people', () => ({ getPeopleForMeeting: jest.fn().mockResolvedValue([]) }));

import { requestPollDecisionForSubject } from '@/lib/tasks/pollDecisions';

const CITY_ID = 'vrilissia';
const MEETING_ID = 'meeting-1';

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
        mockIsEditor.mockResolvedValue(false);
        mockBudget.mockResolvedValue({ ok: true });
    });

    // The button needs no session, and each poll is a job on the task server.
    describe('as a public entry point', () => {
        beforeEach(() => mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT));

        it('counts a poll that a reader starts against the budget of the day', async () => {
            await requestPollDecisionForSubject('subject-1');

            expect(mockBudget).toHaveBeenCalledWith('decision-poll');
        });

        it('starts nothing once the budget of the day is spent', async () => {
            mockBudget.mockResolvedValue({ ok: false, retryAfterMs: 1000 });

            expect(await requestPollDecisionForSubject('subject-1')).toEqual({ status: 'refused' });
            expect(mockStartTask).not.toHaveBeenCalled();
        });

        // A poll that is already running costs nothing more, so it must not use up the budget.
        it('joins a running poll without counting it', async () => {
            mockTaskStatusFindFirst.mockResolvedValue({ id: 'task-0' });

            expect(await requestPollDecisionForSubject('subject-1')).toMatchObject({ status: 'already_running', taskId: 'task-0' });
            expect(mockBudget).not.toHaveBeenCalled();
        });

        // Anyone can send a subject id. The page of an unreleased meeting
        // shows the button to its editors only.
        it('starts nothing for a subject that the caller may not see', async () => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting({ released: false }));

            expect(await requestPollDecisionForSubject('subject-1')).toEqual({ status: 'refused' });
            expect(mockIsEditor).toHaveBeenCalledWith({ cityId: CITY_ID, councilMeetingId: MEETING_ID });
            expect(mockStartTask).not.toHaveBeenCalled();
            expect(mockBudget).not.toHaveBeenCalled();
        });

        it('polls an unreleased meeting for its editor', async () => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting({ released: false }));
            mockIsEditor.mockResolvedValue(true);

            expect(await requestPollDecisionForSubject('subject-1')).toMatchObject({ status: 'requested' });
        });

        // The page shows a released meeting to every reader, whatever the
        // status of its municipality, so the button must work there.
        it('asks nobody for rights on a released meeting', async () => {
            await requestPollDecisionForSubject('subject-1');

            expect(mockIsEditor).not.toHaveBeenCalled();
        });

        // The poll itself refuses these meetings. A click that can start
        // nothing must not use up the budget that readers share.
        it.each([
            ['a meeting that did not take place', { scheduleStatus: 'postponed' }, /did not take place/],
            ['a municipality with no Diavgeia id', { city: { diavgeiaUid: null } }, /Diavgeia UID/],
        ])('counts nothing for %s', async (_what, meeting, message) => {
            mockSubjectFindUnique.mockResolvedValue(inMeeting(meeting));

            await expect(requestPollDecisionForSubject('subject-1')).rejects.toThrow(message);
            expect(mockBudget).not.toHaveBeenCalled();
            expect(mockStartTask).not.toHaveBeenCalled();
        });
    });

    it('polls for an out-of-agenda subject, and sends it to the matcher', async () => {
        mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT);

        const result = await requestPollDecisionForSubject('subject-1');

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

        await requestPollDecisionForSubject('subject-1');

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

        await expect(requestPollDecisionForSubject('subject-1')).rejects.toThrow('takes no decisions');
        expect(mockTaskStatusFindFirst).not.toHaveBeenCalled();
        expect(mockStartTask).not.toHaveBeenCalled();
    });

    it('refuses a withdrawn out-of-agenda subject, which the body rejected as urgent', async () => {
        mockSubjectFindUnique.mockResolvedValue({ ...OUT_OF_AGENDA_SUBJECT, withdrawn: true });

        await expect(requestPollDecisionForSubject('subject-1')).rejects.toThrow(/not eligible for decisions/);
        expect(mockStartTask).not.toHaveBeenCalled();
    });

    it('refuses a before-agenda subject that carries an agenda index', async () => {
        mockSubjectFindUnique.mockResolvedValue({
            ...OUT_OF_AGENDA_SUBJECT,
            agendaItemIndex: 3,
            nonAgendaReason: 'beforeAgenda',
        });

        await expect(requestPollDecisionForSubject('subject-1')).rejects.toThrow(/not eligible for decisions/);
        expect(mockStartTask).not.toHaveBeenCalled();
    });

    it('names the failing fields in the error, so an alert does not need a query', async () => {
        mockSubjectFindUnique.mockResolvedValue({ ...OUT_OF_AGENDA_SUBJECT, withdrawn: true });

        await expect(requestPollDecisionForSubject('subject-1')).rejects.toThrow(
            'nonAgendaReason=outOfAgenda, withdrawn=true',
        );
    });

    it('does not start a second task while one is already running, however long it has run', async () => {
        mockSubjectFindUnique.mockResolvedValue(OUT_OF_AGENDA_SUBJECT);
        mockTaskStatusFindFirst.mockResolvedValue({ id: 'task-running' });

        const result = await requestPollDecisionForSubject('subject-1');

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
