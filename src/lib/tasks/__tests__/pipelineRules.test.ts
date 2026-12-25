/** @jest-environment node */

const mockFindFirst = jest.fn();

jest.mock('../../db/prisma', () => ({
    __esModule: true,
    default: { taskStatus: { findFirst: (...args: unknown[]) => mockFindFirst(...args) } },
}));

import { findConflictingTask } from '../pipelineRules';

beforeEach(() => {
    jest.clearAllMocks();
    mockFindFirst.mockResolvedValue(null);
});

describe('findConflictingTask', () => {
    it('keeps transcribe apart from the corrections and summarize, and the two corrections apart, in both directions', async () => {
        await findConflictingTask('transcribe', 'athens', 'm1');
        // A task whose result has arrived is no longer running: its handler is
        // writing, and may itself be the one starting the next step.
        expect(mockFindFirst.mock.calls[0][0].where).toMatchObject({
            cityId: 'athens', councilMeetingId: 'm1',
            type: { in: ['fixTranscript', 'fixFromMinutes', 'summarize'] }, status: { notIn: ['succeeded', 'failed', 'cancelled'] },
            responseBody: null,
        });

        await findConflictingTask('summarize', 'athens', 'm1');
        expect(mockFindFirst.mock.calls[1][0].where.type).toEqual({ in: ['transcribe', 'fixFromMinutes'] });
        await findConflictingTask('fixTranscript', 'athens', 'm1');
        expect(mockFindFirst.mock.calls[2][0].where.type).toEqual({ in: ['transcribe', 'fixFromMinutes'] });
        await findConflictingTask('fixFromMinutes', 'athens', 'm1');
        expect(mockFindFirst.mock.calls[3][0].where.type).toEqual({ in: ['transcribe', 'fixTranscript', 'summarize'] });
    });

    it('lets every other step through without a read', async () => {
        for (const type of ['processAgenda', 'humanReview', 'generateHighlight', 'pollDecisions'] as const) {
            await expect(findConflictingTask(type, 'athens', 'm1')).resolves.toBeNull();
        }
        expect(mockFindFirst).not.toHaveBeenCalled();
    });

    it('returns the blocking task', async () => {
        mockFindFirst.mockResolvedValue({ id: 't9', type: 'transcribe' });
        await expect(findConflictingTask('summarize', 'athens', 'm1')).resolves.toEqual({ id: 't9', type: 'transcribe' });
    });
});
