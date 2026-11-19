/** @jest-environment node */

/**
 * The order of the checks of the "fetch decision" entry point. The answer
 * for a running poll holds the task id, the municipality and the meeting, so
 * the caller must pass the visibility check before the lookup of that task.
 */

const mockSubjectFindUnique = jest.fn();
const mockTaskStatusFindFirst = jest.fn();
const mockStartTask = jest.fn();

jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: {
        subject: { findUnique: (...args: unknown[]) => mockSubjectFindUnique(...args), findMany: jest.fn().mockResolvedValue([]) },
        taskStatus: { findFirst: (...args: unknown[]) => mockTaskStatusFindFirst(...args) },
        councilMeeting: { findUnique: jest.fn() },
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
jest.mock('@/lib/documents/automatic', () => ({ sendReadyDocuments: jest.fn() }));
jest.mock('@/lib/tasks/tasks', () => ({ startTask: (...args: unknown[]) => mockStartTask(...args) }));
jest.mock('@/lib/db/people', () => ({ getPeopleForMeeting: jest.fn().mockResolvedValue([]) }));

import { requestPollDecisionForSubject } from '@/lib/tasks/pollDecisions';

const subjectOf = (meeting: { released: boolean }) => ({
    id: 'subject-1',
    name: 'Εδαφόπλακα ΟΤ 61',
    agendaItemTitle: null,
    agendaItemIndex: null,
    nonAgendaReason: 'outOfAgenda',
    withdrawn: false,
    cityId: 'vrilissia',
    councilMeetingId: 'meeting-1',
    councilMeeting: {
        kind: 'ordinary',
        continuationOf: null,
        administrativeBody: { tier: 'primary' },
        scheduleStatus: 'scheduled',
        city: { diavgeiaUid: 'uid-1' },
        ...meeting,
    },
});

beforeEach(() => {
    jest.clearAllMocks();
    mockTaskStatusFindFirst.mockResolvedValue({ id: 'task-running' });
    mockIsEditor.mockResolvedValue(false);
    mockBudget.mockResolvedValue({ ok: true });
});

describe('requestPollDecisionForSubject, a poll that already runs', () => {
    it('says nothing about the running poll of a meeting that the caller may not see', async () => {
        mockSubjectFindUnique.mockResolvedValue(subjectOf({ released: false }));

        expect(await requestPollDecisionForSubject('subject-1', '203.0.113.50')).toEqual({ status: 'refused' });
        expect(mockTaskStatusFindFirst).not.toHaveBeenCalled();
    });

    it('joins the running poll of an unreleased meeting for its editor', async () => {
        mockSubjectFindUnique.mockResolvedValue(subjectOf({ released: false }));
        mockIsEditor.mockResolvedValue(true);

        expect(await requestPollDecisionForSubject('subject-1', '203.0.113.50')).toEqual({
            status: 'already_running',
            taskId: 'task-running',
            cityId: 'vrilissia',
            meetingId: 'meeting-1',
        });
    });
});
