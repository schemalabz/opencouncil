/** @jest-environment node */

const mockTaskFindUnique = jest.fn();
const mockTaskFindFirst = jest.fn();
const mockApplyCorrection = jest.fn();
const mockApplySpeakerHints = jest.fn();
const mockStartMinutesCorrection = jest.fn();

jest.mock('server-only', () => ({}));
jest.mock('@/lib/db/prisma', () => ({
  __esModule: true,
  default: {
    taskStatus: {
      findUnique: (...args: unknown[]) => mockTaskFindUnique(...args),
      findFirst: (...args: unknown[]) => mockTaskFindFirst(...args),
    },
  },
}));
jest.mock('@/lib/db/minutesCorrections', () => ({
  applyMinutesCorrection: (...args: unknown[]) => mockApplyCorrection(...args),
}));
jest.mock('@/lib/db/utils', () => ({ getFixTranscriptRequestBody: jest.fn() }));
jest.mock('@/lib/tasks/tasks', () => ({ startTask: jest.fn() }));
jest.mock('../speakerHints', () => ({ applySpeakerHints: (...args: unknown[]) => mockApplySpeakerHints(...args) }));
jest.mock('../fixFromMinutesInternal', () => ({ startMinutesCorrectionIfDue: (...args: unknown[]) => mockStartMinutesCorrection(...args) }));

import { MEDIA_FAILURE_RESPONSE_PREFIX } from '../mediaMetadata';
import { handleFixTranscriptResult } from '../fixTranscriptInternal';

const TASK_CREATED = new Date('2026-09-18T10:10:00Z');
const result = {
  updateUtterances: [{ utteranceId: 'u1', text: 'Διορθωμένο.', markUncertain: false }],
  speakerHints: [{ speakerTagId: 't1', personId: 'anna', actionable: true, evidenceKind: 'named' as const, confidence: 95, evidence: 'e' }],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockTaskFindUnique.mockResolvedValue({ cityId: 'city-1', councilMeetingId: 'meeting-1', createdAt: TASK_CREATED });
  mockTaskFindFirst.mockResolvedValue(null);
  mockApplyCorrection.mockResolvedValue('written');
});

describe('handleFixTranscriptResult', () => {
  it('applies the text corrections and the speaker hints of the latest run', async () => {
    await handleFixTranscriptResult('task-1', result);

    // The write is the guarded one that fixFromMinutes uses: a person's text
    // stays, and the history row commits with the text.
    expect(mockApplyCorrection).toHaveBeenCalledWith('task-1', result.updateUtterances[0]);
    expect(mockApplySpeakerHints).toHaveBeenCalledWith('task-1', result.speakerHints, []);
  });

  it('reports the corrections kept for a person and the utterances not found', async () => {
    mockApplyCorrection
      .mockResolvedValueOnce('written')
      .mockResolvedValueOnce('keptForPerson')
      .mockResolvedValueOnce('utteranceMissing');
    const updateUtterances = ['u1', 'u2', 'u3'].map(utteranceId => ({ utteranceId, text: 'x', markUncertain: false }));

    await handleFixTranscriptResult('task-1', { updateUtterances });

    expect(mockApplyCorrection).toHaveBeenCalledTimes(3);
    expect(console.log).toHaveBeenCalledWith("Updated 1 utterances (1 kept for a person's edit, 1 not found)");
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('u3'));
  });

  it('passes on the labels of speakers who are not on the roster', async () => {
    const unlistedSpeakerHints = [{ speakerTagId: 't2', name: 'Παπαδόπουλος Γιώργος - κάτοικος', actionable: true, evidenceKind: 'named' as const, confidence: 90, evidence: 'e' }];
    await handleFixTranscriptResult('task-1', { ...result, unlistedSpeakerHints });

    expect(mockApplySpeakerHints).toHaveBeenCalledWith('task-1', result.speakerHints, unlistedSpeakerHints);
  });

  it('looks for a later transcribe, fixTranscript or fixFromMinutes run of the same meeting whose result has arrived', async () => {
    await handleFixTranscriptResult('task-1', result);

    // A later run counts from the moment its payload is in, not only once its
    // handler has finished and the status reads succeeded.
    expect(mockTaskFindFirst.mock.calls[0][0].where).toEqual({
      cityId: 'city-1',
      councilMeetingId: 'meeting-1',
      OR: [{ status: 'succeeded' }, { responseBody: { not: null }, NOT: { responseBody: { startsWith: MEDIA_FAILURE_RESPONSE_PREFIX } } }],
      type: { in: ['transcribe', 'fixTranscript', 'fixFromMinutes'] },
      createdAt: { gt: TASK_CREATED },
    });
  });

  it('hands the meeting to the minutes correction, which starts it when the meeting has its minutes', async () => {
    await handleFixTranscriptResult('task-1', result);
    expect(mockStartMinutesCorrection).toHaveBeenCalledWith('task-1', 'fixTranscript');
  });

  it('ignores a superseded result whole: no old text comes back, no hints are applied', async () => {
    mockTaskFindFirst.mockResolvedValue({ id: 'later-run' });

    await handleFixTranscriptResult('task-1', result);

    expect(mockApplyCorrection).not.toHaveBeenCalled();
    expect(mockApplySpeakerHints).not.toHaveBeenCalled();
  });

  it('leaves the hints of an earlier run alone when the result carries none', async () => {
    await handleFixTranscriptResult('task-1', { updateUtterances: result.updateUtterances });

    expect(mockApplyCorrection).toHaveBeenCalledTimes(1);
    expect(mockApplySpeakerHints).not.toHaveBeenCalled();
  });

  it('keeps the text corrections when applying the hints fails', async () => {
    mockApplySpeakerHints.mockRejectedValue(new Error('boom'));

    await expect(handleFixTranscriptResult('task-1', result)).resolves.toBeUndefined();
    expect(mockApplyCorrection).toHaveBeenCalledTimes(1);
  });

  it('fails loudly when the task is unknown', async () => {
    mockTaskFindUnique.mockResolvedValue(null);

    await expect(handleFixTranscriptResult('missing', result)).rejects.toThrow('Task not found');
    expect(mockApplyCorrection).not.toHaveBeenCalled();
  });
});
