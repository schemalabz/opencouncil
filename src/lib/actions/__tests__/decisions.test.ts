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
// Only personClient: the action counts nothing itself, so a call of admitPerson fails here.
const mockPersonClient = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ personClient: (...args: unknown[]) => mockPersonClient(...args) }));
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
        mockPersonClient.mockReset().mockResolvedValue({ ok: true, client: '203.0.113.50' });
        mockRequestPollForSubject.mockReset().mockResolvedValue(started);
    });

    // The core function counts the client where a job starts: a click that
    // joins a running poll counts nothing (pollDecisionsSubjectRequest.test.ts).
    it("hands the client of a person's browser to the core function, which counts it", async () => {
        await expect(requestPollDecisionForSubject('subject-1')).resolves.toEqual(started);
        expect(mockRequestPollForSubject).toHaveBeenCalledWith('subject-1', '203.0.113.50');
    });

    // The core function reads the subject first. A program must not reach
    // that query, nor any count.
    it('refuses a program before any query, and without a throw', async () => {
        mockPersonClient.mockResolvedValue({ ok: false, reason: 'automated' });

        await expect(requestPollDecisionForSubject('subject-1')).resolves.toEqual({ status: 'refused' });
        expect(mockRequestPollForSubject).not.toHaveBeenCalled();
    });

    it.each([[{ id: 'x' }], ['s'.repeat(65)], [undefined]])('refuses an id that is not a subject id: %p', async (id) => {
        await expect(requestPollDecisionForSubject(id as never)).resolves.toEqual({ status: 'refused' });
        expect(mockPersonClient).not.toHaveBeenCalled();
        expect(mockRequestPollForSubject).not.toHaveBeenCalled();
    });
});
