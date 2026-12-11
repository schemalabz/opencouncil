/** @jest-environment node */

const mockMeetingFindUnique = jest.fn();

jest.mock('../../db/prisma', () => ({
    __esModule: true,
    default: {
        councilMeeting: { findUnique: (...args: unknown[]) => mockMeetingFindUnique(...args) },
    },
}));
jest.mock('../processAgendaInternal', () => ({ requestProcessAgendaInternal: jest.fn() }));
jest.mock('../transcribeInternal', () => ({ requestTranscribeInternal: jest.fn() }));
jest.mock('../fixTranscriptInternal', () => ({ requestFixTranscriptInternal: jest.fn() }));
jest.mock('../fixFromMinutesInternal', () => ({ requestFixFromMinutesInternal: jest.fn() }));
jest.mock('../summarizeInternal', () => ({ requestSummarizeInternal: jest.fn() }));
// The poll's own tests cover it; its module reaches the session code.
jest.mock('../pollDecisions', () => ({ startDecisionPoll: jest.fn() }));

import { startMeetingTask } from '../startMeetingTask';
import { requestFixFromMinutesInternal } from '../fixFromMinutesInternal';
import { requestProcessAgendaInternal } from '../processAgendaInternal';
import { requestTranscribeInternal } from '../transcribeInternal';
import { requestFixTranscriptInternal } from '../fixTranscriptInternal';
import { requestSummarizeInternal } from '../summarizeInternal';
import { PipelineBusyError, TaskAlreadyExistsError } from '../types';
import { ApiError, BadRequestError, ConflictError, NotFoundError } from '../../api/errors';

const TASK = { id: 't1', type: 'transcribe', status: 'pending' };

const meeting = (overrides: object = {}) => ({
    youtubeUrl: 'https://youtu.be/abc',
    agendaUrl: 'https://example.com/agenda.pdf',
    _count: { speakerSegments: 0 },
    ...overrides,
});

beforeEach(() => {
    jest.clearAllMocks();
    mockMeetingFindUnique.mockResolvedValue(meeting());
    for (const fn of [requestProcessAgendaInternal, requestTranscribeInternal, requestFixTranscriptInternal, requestFixFromMinutesInternal, requestSummarizeInternal]) {
        (fn as jest.Mock).mockResolvedValue(TASK);
    }
});

describe('startMeetingTask', () => {
    it('refuses an unknown meeting', async () => {
        mockMeetingFindUnique.mockResolvedValue(null);
        await expect(startMeetingTask('athens', 'm1', { type: 'transcribe' })).rejects.toThrow(NotFoundError);
    });

    it('transcribes the video of the meeting by default, or the one passed', async () => {
        await startMeetingTask('athens', 'm1', { type: 'transcribe' });
        expect(requestTranscribeInternal).toHaveBeenCalledWith('https://youtu.be/abc', 'm1', 'athens', { force: false, fast: undefined });

        await startMeetingTask('athens', 'm1', { type: 'transcribe', videoUrl: 'https://example.com/v.mp4', force: true, fast: true });
        expect(requestTranscribeInternal).toHaveBeenLastCalledWith('https://example.com/v.mp4', 'm1', 'athens', { force: true, fast: true });
    });

    it('refuses to transcribe without a video', async () => {
        mockMeetingFindUnique.mockResolvedValue(meeting({ youtubeUrl: null }));
        await expect(startMeetingTask('athens', 'm1', { type: 'transcribe' })).rejects.toThrow(BadRequestError);
        expect(requestTranscribeInternal).not.toHaveBeenCalled();
    });

    it('processes the agenda of the meeting, or refuses without one', async () => {
        await startMeetingTask('athens', 'm1', { type: 'processAgenda' });
        expect(requestProcessAgendaInternal).toHaveBeenCalledWith('https://example.com/agenda.pdf', 'm1', 'athens', { force: false });

        mockMeetingFindUnique.mockResolvedValue(meeting({ agendaUrl: null }));
        await expect(startMeetingTask('athens', 'm1', { type: 'processAgenda' })).rejects.toThrow(BadRequestError);
    });

    it('names the way out of a stuck task in the running refusal, force or not', async () => {
        (requestTranscribeInternal as jest.Mock).mockRejectedValue(new TaskAlreadyExistsError('transcribe', 'already_running'));
        const failure = startMeetingTask('athens', 'm1', { type: 'transcribe', force: true });
        await expect(failure).rejects.toThrow(ConflictError);
        await expect(failure).rejects.toThrow(/already running.*\/athens\/m1\/admin/);
    });

    it('tells the caller that a succeeded step needs force', async () => {
        (requestSummarizeInternal as jest.Mock).mockRejectedValue(new TaskAlreadyExistsError('summarize', 'already_succeeded'));
        mockMeetingFindUnique.mockResolvedValue(meeting({ _count: { speakerSegments: 3 } }));
        await expect(startMeetingTask('athens', 'm1', { type: 'summarize' })).rejects.toThrow(/Pass force/);
    });

    it('reports a step that startTask refused beside a running one as a conflict to wait out', async () => {
        (requestSummarizeInternal as jest.Mock).mockRejectedValue(new PipelineBusyError('summarize', 'transcribe'));
        mockMeetingFindUnique.mockResolvedValue(meeting({ _count: { speakerSegments: 3 } }));
        const failure = startMeetingTask('athens', 'm1', { type: 'summarize', force: true });
        await expect(failure).rejects.toThrow(ConflictError);
        await expect(failure).rejects.toThrow(/transcribe task is still running.*with or without force/);
    });

    it('lets a typed refusal of a core through as it is', async () => {
        (requestTranscribeInternal as jest.Mock).mockRejectedValue(new ConflictError('The meeting already has a transcript.'));
        await expect(startMeetingTask('athens', 'm1', { type: 'transcribe' })).rejects.toThrow(ConflictError);
    });

    it('needs a transcript for fixTranscript and summarize', async () => {
        await expect(startMeetingTask('athens', 'm1', { type: 'fixTranscript' })).rejects.toThrow(BadRequestError);
        await expect(startMeetingTask('athens', 'm1', { type: 'summarize' })).rejects.toThrow(BadRequestError);

        mockMeetingFindUnique.mockResolvedValue(meeting({ _count: { speakerSegments: 3 } }));
        await startMeetingTask('athens', 'm1', { type: 'summarize', additionalInstructions: 'Focus on the budget' });
        expect(requestSummarizeInternal).toHaveBeenCalledWith('athens', 'm1', [], 'Focus on the budget', { force: false });
        await startMeetingTask('athens', 'm1', { type: 'fixTranscript', force: true });
        expect(requestFixTranscriptInternal).toHaveBeenCalledWith('m1', 'athens', { force: true });
    });


    it('reports a task server refusal to the caller', async () => {
        (requestTranscribeInternal as jest.Mock).mockRejectedValue(new Error('Failed to start task: Bad Gateway (queue full)'));
        const failure = startMeetingTask('athens', 'm1', { type: 'transcribe' });
        await expect(failure).rejects.toBeInstanceOf(ApiError);
        await expect(failure).rejects.toThrow(/queue full/);
    });
});

describe('fixFromMinutes', () => {
    it('refuses a meeting without a transcript, and one without the minutes', async () => {
        await expect(startMeetingTask('athens', 'm1', { type: 'fixFromMinutes' })).rejects.toThrow(BadRequestError);

        mockMeetingFindUnique.mockResolvedValue(meeting({ _count: { speakerSegments: 3 }, municipalMinutesUrl: null }));
        await expect(startMeetingTask('athens', 'm1', { type: 'fixFromMinutes' })).rejects.toThrow(/no municipal minutes/);
        expect(requestFixFromMinutesInternal).not.toHaveBeenCalled();
    });

    it('starts with the minutes of the meeting, or with the minutes it is given', async () => {
        mockMeetingFindUnique.mockResolvedValue(meeting({ _count: { speakerSegments: 3 }, municipalMinutesUrl: 'https://example.com/m.pdf' }));
        await startMeetingTask('athens', 'm1', { type: 'fixFromMinutes', force: true });
        expect(requestFixFromMinutesInternal).toHaveBeenCalledWith('m1', 'athens', { force: true, municipalMinutesUrl: undefined });

        mockMeetingFindUnique.mockResolvedValue(meeting({ _count: { speakerSegments: 3 }, municipalMinutesUrl: null }));
        await startMeetingTask('athens', 'm1', { type: 'fixFromMinutes', municipalMinutesUrl: 'https://example.com/new.pdf' });
        expect(requestFixFromMinutesInternal).toHaveBeenLastCalledWith('m1', 'athens', { force: false, municipalMinutesUrl: 'https://example.com/new.pdf' });
    });
});
