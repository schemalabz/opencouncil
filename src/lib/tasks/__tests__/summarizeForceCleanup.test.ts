/** @jest-environment node */

import { requestSummarize, handleSummarizeResult } from '../summarize';
import { SummarizeResult } from '../../apiTypes';

/**
 * Tests for the summarize cleanup and force semantics.
 *
 * The `force` flag on requestSummarize controls ONLY idempotency — whether
 * the task is allowed to run again if it already succeeded. It does NOT
 * control cleanup.
 *
 * Stale topic labels and discussion statuses are removed when a successful
 * callback arrives, never when the task is requested. handleSummarizeResult
 * deletes the labels in its summaries transaction. It hands the statuses to
 * saveSubjectsForMeeting, which these tests mock, so only that hand-over is
 * checked here. tests/integration/task-handlers.test.ts fails each
 * transaction against a real database and checks that nothing is lost.
 */

const CITY_ID = 'city-1';
const MEETING_ID = 'meeting-1';
const TASK_ID = 'task-1';

const mockTopicLabelDeleteMany = jest.fn().mockResolvedValue({ count: 0 });
const mockUtteranceUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
const mockTransaction = jest.fn().mockResolvedValue([]);
const mockTaskStatusFindUnique = jest.fn().mockResolvedValue({
  id: TASK_ID,
  councilMeeting: {
    id: MEETING_ID,
    cityId: CITY_ID,
    city: { name_en: 'TestCity' },
    name: 'Test Meeting',
    administrativeBody: null,
  },
});

jest.mock('../../db/prisma', () => ({
  __esModule: true,
  default: {
    taskStatus: {
      findUnique: (...args: unknown[]) => mockTaskStatusFindUnique(...args),
    },
    topicLabel: {
      deleteMany: (...args: unknown[]) => mockTopicLabelDeleteMany(...args),
    },
    utterance: {
      updateMany: (...args: unknown[]) => mockUtteranceUpdateMany(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

const mockGetAvailableSpeakerSegmentIds = jest.fn().mockResolvedValue([]);
const mockSaveSubjectsForMeeting = jest.fn().mockResolvedValue(new Map());
const mockGetSummarizeRequestBody = jest.fn().mockResolvedValue({ transcript: [] });
const mockSetMeetingReleasedWithEffects = jest.fn().mockResolvedValue({});
jest.mock('../../db/meetings', () => ({
  getCouncilMeeting: jest.fn(),
  setMeetingReleaseDirect: (...args: unknown[]) => mockSetMeetingReleasedWithEffects(...args),
}));
const mockHasSummary = jest.fn().mockResolvedValue(false);
jest.mock('../../db/tasksInternal', () => ({
  meetingHasSucceededTask: (...args: unknown[]) => mockHasSummary(...args),
}));
jest.mock('../../db/utils', () => ({
  getAvailableSpeakerSegmentIds: (...args: unknown[]) => mockGetAvailableSpeakerSegmentIds(...args),
  saveSubjectsForMeeting: (...args: unknown[]) => mockSaveSubjectsForMeeting(...args),
  getTopicsByName: async () => new Map(),
  getSummarizeRequestBody: (...args: unknown[]) => mockGetSummarizeRequestBody(...args),
}));

const mockStartTask = jest.fn().mockResolvedValue({ id: TASK_ID });
const mockGenerateImagesForMeeting = jest.fn().mockResolvedValue(undefined);
jest.mock('../../subjectImages', () => ({
  generateImagesForMeeting: (...args: unknown[]) => mockGenerateImagesForMeeting(...args),
}));
const mockReportFailure = jest.fn();
jest.mock('../../reportFailure', () => ({ reportFailure: (...args: unknown[]) => mockReportFailure(...args) }));

const mockAfter = jest.fn();
jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: (fn: () => unknown) => mockAfter(fn),
}));

jest.mock('../tasks', () => ({
  startTask: (...args: unknown[]) => mockStartTask(...args),
}));

const mockSendReadyDocuments = jest.fn().mockResolvedValue([]);
const mockWaitsForPoll = jest.fn().mockReturnValue(false);
jest.mock('../../documents/automatic', () => ({
  sendReadyDocuments: (...args: unknown[]) => mockSendReadyDocuments(...args),
  waitsForPoll: (...args: unknown[]) => mockWaitsForPoll(...args),
}));

const mockPollDecisionsForMeeting = jest.fn().mockResolvedValue(undefined);
jest.mock('../pollDecisions', () => ({
  pollDecisionsForMeeting: (...args: unknown[]) => mockPollDecisionsForMeeting(...args),
}));

jest.mock('../../auth', () => ({
  withRight: jest.fn().mockResolvedValue(undefined),
}));

const mockStartMinutesCorrection = jest.fn();
jest.mock('../fixFromMinutesInternal', () => ({
  startMinutesCorrectionIfDue: (...args: unknown[]) => mockStartMinutesCorrection(...args),
}));

const EMPTY_RESPONSE: SummarizeResult = {
  speakerSegmentSummaries: [],
  subjects: [],
  utteranceDiscussionStatuses: [],
};

describe('requestSummarize — force controls idempotency only', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('passes force:false to startTask by default (idempotency enforced)', async () => {
    await requestSummarize(CITY_ID, MEETING_ID);

    expect(mockStartTask).toHaveBeenCalledWith(
      'summarize',
      expect.anything(),
      MEETING_ID,
      CITY_ID,
      { force: false },
    );
  });

  it('passes force:true to startTask when requested (idempotency bypassed)', async () => {
    await requestSummarize(CITY_ID, MEETING_ID, [], undefined, { force: true });

    expect(mockStartTask).toHaveBeenCalledWith(
      'summarize',
      expect.anything(),
      MEETING_ID,
      CITY_ID,
      { force: true },
    );
  });

  it('never does cleanup, even with force:true', async () => {
    await requestSummarize(CITY_ID, MEETING_ID, [], undefined, { force: true });

    expect(mockTopicLabelDeleteMany).not.toHaveBeenCalled();
    expect(mockUtteranceUpdateMany).not.toHaveBeenCalled();
  });
});

describe('handleSummarizeResult — replaces stale data on success', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('resumes a refused correction from the municipal minutes once the summary is saved (#876)', async () => {
    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);
    expect(mockStartMinutesCorrection).toHaveBeenCalledWith(TASK_ID, 'summarize');
  });

  it('keeps a saved summary when the minutes check fails', async () => {
    mockStartMinutesCorrection.mockRejectedValueOnce(new Error('database down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(handleSummarizeResult(TASK_ID, EMPTY_RESPONSE)).resolves.toBeUndefined();
  });

  it('schedules the subject illustrations and the document sends with after(), once the subjects are saved', async () => {
    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    // Scheduled, not started: the work must outlive the response, not escape it.
    expect(mockGenerateImagesForMeeting).not.toHaveBeenCalled();
    expect(mockSendReadyDocuments).not.toHaveBeenCalled();
    expect(mockAfter).toHaveBeenCalledTimes(2);
    expect(mockAfter.mock.invocationCallOrder[0]).toBeGreaterThan(mockSaveSubjectsForMeeting.mock.invocationCallOrder[0]);

    await mockAfter.mock.calls[0][0]();
    expect(mockGenerateImagesForMeeting).toHaveBeenCalledWith(CITY_ID, MEETING_ID);
    // The minutes waited for the subjects this run saved (#874)
    await mockAfter.mock.calls[1][0]();
    expect(mockSendReadyDocuments).toHaveBeenCalledWith(CITY_ID, MEETING_ID);
  });

  describe('the minutes that wait for a poll after the summarize', () => {
    const outcomes = [{ document: 'minutes', readiness: { state: 'wait', reason: 'poll', dueAt: null }, result: { success: true, skipped: true } }];
    const runDocumentHook = async () => {
      await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);
      await mockAfter.mock.calls[1][0]();
    };

    beforeEach(() => {
      mockSendReadyDocuments.mockResolvedValue(outcomes);
    });

    afterEach(() => {
      mockSendReadyDocuments.mockResolvedValue([]);
      mockWaitsForPoll.mockReturnValue(false);
      mockPollDecisionsForMeeting.mockResolvedValue(undefined);
    });

    it('starts one silent decision poll of the meeting when a document waits for it', async () => {
      mockWaitsForPoll.mockReturnValue(true);
      await runDocumentHook();
      expect(mockWaitsForPoll).toHaveBeenCalledWith(outcomes);
      expect(mockPollDecisionsForMeeting).toHaveBeenCalledTimes(1);
      expect(mockPollDecisionsForMeeting).toHaveBeenCalledWith(CITY_ID, MEETING_ID, { silent: true });
      expect(mockPollDecisionsForMeeting.mock.invocationCallOrder[0]).toBeGreaterThan(mockSendReadyDocuments.mock.invocationCallOrder[0]);
    });

    it('starts no poll when no document waits for one', async () => {
      mockWaitsForPoll.mockReturnValue(false);
      await runDocumentHook();
      expect(mockPollDecisionsForMeeting).not.toHaveBeenCalled();
    });

    it('logs a poll that cannot start, and does not throw', async () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockWaitsForPoll.mockReturnValue(true);
      mockPollDecisionsForMeeting.mockRejectedValue(new Error('task server down'));
      await expect(runDocumentHook()).resolves.toBeUndefined();
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('Could not start the decision poll'), expect.any(Error));
      consoleError.mockRestore();
    });
  });

  it('deletes the topic labels of the meeting', async () => {
    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    expect(mockTopicLabelDeleteMany).toHaveBeenCalledWith({
      where: {
        speakerSegment: { meetingId: MEETING_ID, cityId: CITY_ID },
      },
    });
  });

  it('hands the response statuses to saveSubjectsForMeeting and does not reset them itself', async () => {
    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    expect(mockSaveSubjectsForMeeting).toHaveBeenCalledWith([], CITY_ID, MEETING_ID, []);
    expect(mockUtteranceUpdateMany).not.toHaveBeenCalled();
  });

  it('hands an empty list, not undefined, for a response without statuses', async () => {
    const legacyResponse: SummarizeResult = { speakerSegmentSummaries: [], subjects: [] };

    await handleSummarizeResult(TASK_ID, legacyResponse);

    expect(mockSaveSubjectsForMeeting).toHaveBeenCalledWith([], CITY_ID, MEETING_ID, []);
  });

  it('passes the topic-label cleanup into the same $transaction array (atomicity)', async () => {
    // Identity check: the delete must be an element of the array, not awaited before it.
    const deleteOp = Symbol('deleteTopicLabels');
    mockTopicLabelDeleteMany.mockReturnValueOnce(deleteOp);

    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    expect(mockTransaction).toHaveBeenCalled();
    const [transactionArg, options] = mockTransaction.mock.calls[0];
    expect(transactionArg).toContain(deleteOp);
    // The default of 5 seconds rolls back the summaries of a long meeting.
    expect(options).toMatchObject({ timeout: 120_000 });
  });
});

describe('handleSummarizeResult — releases the meeting of a body with no operator (#829)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('releases an unreleased meeting of a secondary body once the summary is saved', async () => {
    mockTaskStatusFindUnique.mockResolvedValueOnce({
      id: TASK_ID,
      councilMeeting: {
        id: MEETING_ID, cityId: CITY_ID, city: { name_en: 'TestCity' }, name: 'Test Meeting', released: false,
        administrativeBody: { type: 'youthCouncil', notificationBehavior: 'NOTIFICATIONS_DISABLED' },
      },
    });

    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    expect(mockSetMeetingReleasedWithEffects).toHaveBeenCalledWith(CITY_ID, MEETING_ID, true);
  });

  it('alerts the operators when the release fails, and keeps the saved summary', async () => {
    mockSetMeetingReleasedWithEffects.mockRejectedValueOnce(new Error('database down'));
    mockTaskStatusFindUnique.mockResolvedValueOnce({
      id: TASK_ID,
      councilMeeting: {
        id: MEETING_ID, cityId: CITY_ID, city: { name_en: 'TestCity' }, name: 'Test Meeting', released: false,
        administrativeBody: { type: 'youthCouncil', notificationBehavior: 'NOTIFICATIONS_DISABLED' },
      },
    });

    await expect(handleSummarizeResult(TASK_ID, EMPTY_RESPONSE)).resolves.toBeUndefined();

    expect(mockReportFailure).toHaveBeenCalledWith({
      category: 'todo', kind: 'release-failed', subject: `${CITY_ID}/${MEETING_ID}`, source: 'Unattended release',
      message: `Failed to release ${CITY_ID}/${MEETING_ID} after its summary`, error: expect.any(Error), context: { cityId: CITY_ID, meetingId: MEETING_ID },
    });
  });

  it('leaves a hidden meeting that has a summary already as it is: an admin hid it', async () => {
    mockHasSummary.mockResolvedValueOnce(true);
    mockTaskStatusFindUnique.mockResolvedValueOnce({
      id: TASK_ID,
      councilMeeting: {
        id: MEETING_ID, cityId: CITY_ID, city: { name_en: 'TestCity' }, name: 'Test Meeting', released: false,
        administrativeBody: { type: 'youthCouncil', notificationBehavior: 'NOTIFICATIONS_DISABLED' },
      },
    });

    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    expect(mockHasSummary).toHaveBeenCalledWith(CITY_ID, MEETING_ID, 'summarize');
    expect(mockSetMeetingReleasedWithEffects).not.toHaveBeenCalled();
  });

  it('leaves the meeting of a primary body, and a meeting that is public already, as they are', async () => {
    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);
    mockTaskStatusFindUnique.mockResolvedValueOnce({
      id: TASK_ID,
      councilMeeting: {
        id: MEETING_ID, cityId: CITY_ID, city: { name_en: 'TestCity' }, name: 'Test Meeting', released: true,
        administrativeBody: { type: 'youthCouncil', notificationBehavior: 'NOTIFICATIONS_DISABLED' },
      },
    });
    await handleSummarizeResult(TASK_ID, EMPTY_RESPONSE);

    expect(mockSetMeetingReleasedWithEffects).not.toHaveBeenCalled();
  });
});
