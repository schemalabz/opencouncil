/** @jest-environment node */
const mockWithRight = jest.fn();
jest.mock('@/lib/auth', () => ({
    withRight: (...args: unknown[]) => mockWithRight(...args),
}));
const mockGetPollingHistory = jest.fn();
const mockGetLastPollTime = jest.fn();
const mockRequestPollForSubject = jest.fn();
jest.mock('@/lib/tasks/pollDecisions', () => ({
    requestPollDecisions: jest.fn(),
    resolveCandidateConflict: jest.fn(),
    getPollingHistoryForMeeting: (...args: unknown[]) => mockGetPollingHistory(...args),
    getLastPollTimeForMeeting: (...args: unknown[]) => mockGetLastPollTime(...args),
    requestPollDecisionForSubject: (...args: unknown[]) => mockRequestPollForSubject(...args),
}));
// Only personClient: the action counts nothing itself, so a call of admitPerson fails here.
const mockPersonClient = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ personClient: (...args: unknown[]) => mockPersonClient(...args) }));
const mockGetDecision = jest.fn();
jest.mock('@/lib/db/decisions', () => ({ getDecisionForSubject: (...args: unknown[]) => mockGetDecision(...args) }));

import { getDecisionForSubject, getLastPollTimeForMeeting, getPollingHistoryForMeeting, requestPollDecisionForSubject } from '../decisions';

beforeEach(() => {
    mockWithRight.mockReset();
    mockGetPollingHistory.mockReset();
    mockGetPollingHistory.mockResolvedValue({ totalPolls: 1 });
});

describe('getPollingHistoryForMeeting', () => {
    it('authorizes the caller for the meeting it was handed', async () => {
        mockWithRight.mockResolvedValue(true);
        await expect(getPollingHistoryForMeeting('city-1', 'meeting-1')).resolves.toEqual({ totalPolls: 1 });
        expect(mockWithRight).toHaveBeenCalledWith('records.read', { cityId: 'city-1', councilMeetingId: 'meeting-1' });
    });

    it('reads nothing when the caller is not authorized', async () => {
        mockWithRight.mockRejectedValue(new Error('Not authorized'));
        await expect(getPollingHistoryForMeeting('city-1', 'meeting-1')).rejects.toThrow('Not authorized');
        expect(mockGetPollingHistory).not.toHaveBeenCalled();
    });
});

// Two public reads. A value that is not an id made the query throw, and a throw alerts the team.
describe('the public decision reads', () => {
    beforeEach(() => {
        mockGetDecision.mockReset().mockResolvedValue({ ada: 'ΑΔΑ' });
        mockGetLastPollTime.mockReset().mockResolvedValue('2026-01-01T00:00:00.000Z');
    });

    it('read with an id', async () => {
        await expect(getDecisionForSubject('subject-1')).resolves.toEqual({ ada: 'ΑΔΑ' });
        await expect(getLastPollTimeForMeeting('meeting-1', 'city-1')).resolves.toBe('2026-01-01T00:00:00.000Z');
        expect(mockGetLastPollTime).toHaveBeenCalledWith('meeting-1', 'city-1');
    });

    it.each([[{ not: 'x' }], [7], [''], [null], [undefined]])('answer null for %p, before any query', async (id) => {
        await expect(getDecisionForSubject(id as never)).resolves.toBeNull();
        await expect(getLastPollTimeForMeeting(id as never, 'city-1')).resolves.toBeNull();
        await expect(getLastPollTimeForMeeting('meeting-1', id as never)).resolves.toBeNull();
        expect(mockGetDecision).not.toHaveBeenCalled();
        expect(mockGetLastPollTime).not.toHaveBeenCalled();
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

    it.each([[{ id: 'x' }], ['s'.repeat(65)], [''], [undefined]])('refuses an id that is not a subject id: %p', async (id) => {
        await expect(requestPollDecisionForSubject(id as never)).resolves.toEqual({ status: 'refused' });
        expect(mockPersonClient).not.toHaveBeenCalled();
        expect(mockRequestPollForSubject).not.toHaveBeenCalled();
    });
});
