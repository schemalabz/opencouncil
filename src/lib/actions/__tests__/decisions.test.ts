/** @jest-environment node */
const mockWithUserAuthorizedToEdit = jest.fn();
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: (...args: unknown[]) => mockWithUserAuthorizedToEdit(...args),
}));
const mockGetPollingHistory = jest.fn();
const mockRequestPollForSubject = jest.fn();
jest.mock('@/lib/tasks/pollDecisions', () => ({
    requestPollDecisions: jest.fn(),
    resolveCandidateConflict: jest.fn(),
    getPollingHistoryForMeeting: (...args: unknown[]) => mockGetPollingHistory(...args),
    getLastPollTimeForMeeting: jest.fn(),
    requestPollDecisionForSubject: (...args: unknown[]) => mockRequestPollForSubject(...args),
}));
const mockAdmitPerson = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ admitPerson: (...args: unknown[]) => mockAdmitPerson(...args) }));
jest.mock('@/lib/db/decisions', () => ({ getDecisionForSubject: jest.fn() }));

import { getPollingHistoryForMeeting, requestPollDecisionForSubject } from '../decisions';

beforeEach(() => {
    mockWithUserAuthorizedToEdit.mockReset();
    mockGetPollingHistory.mockReset();
    mockGetPollingHistory.mockResolvedValue({ totalPolls: 1 });
});

describe('getPollingHistoryForMeeting', () => {
    it('authorizes the caller for the meeting it was handed', async () => {
        mockWithUserAuthorizedToEdit.mockResolvedValue(true);
        await expect(getPollingHistoryForMeeting('city-1', 'meeting-1')).resolves.toEqual({ totalPolls: 1 });
        expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({ cityId: 'city-1', councilMeetingId: 'meeting-1' });
    });

    it('reads nothing when the caller is not authorized', async () => {
        mockWithUserAuthorizedToEdit.mockRejectedValue(new Error('Not authorized'));
        await expect(getPollingHistoryForMeeting('city-1', 'meeting-1')).rejects.toThrow('Not authorized');
        expect(mockGetPollingHistory).not.toHaveBeenCalled();
    });
});

// The "fetch decision" button of a subject page: no session, and a job on the task server per poll.
describe('requestPollDecisionForSubject', () => {
    const started = { status: 'requested', taskId: 't1', cityId: 'city-1', meetingId: 'meeting-1' };

    beforeEach(() => {
        mockAdmitPerson.mockReset().mockResolvedValue({ ok: true });
        mockRequestPollForSubject.mockReset().mockResolvedValue(started);
    });

    it("starts the poll for a person's browser inside its cap", async () => {
        await expect(requestPollDecisionForSubject('subject-1')).resolves.toEqual(started);
        expect(mockAdmitPerson).toHaveBeenCalledWith('decision-poll');
        expect(mockRequestPollForSubject).toHaveBeenCalledWith('subject-1');
    });

    it.each([
        ['a program', { ok: false, reason: 'automated' }],
        ['a client past its cap', { ok: false, reason: 'cap', retryAfterMs: 1000 }],
    ])('refuses %s without a poll, and without a throw', async (_who, refusal) => {
        mockAdmitPerson.mockResolvedValue(refusal);

        await expect(requestPollDecisionForSubject('subject-1')).resolves.toEqual({ status: 'refused' });
        expect(mockRequestPollForSubject).not.toHaveBeenCalled();
    });

    it.each([[{ id: 'x' }], ['s'.repeat(65)], [undefined]])('refuses an id that is not a subject id: %p', async (id) => {
        await expect(requestPollDecisionForSubject(id as never)).resolves.toEqual({ status: 'refused' });
        expect(mockAdmitPerson).not.toHaveBeenCalled();
    });
});
