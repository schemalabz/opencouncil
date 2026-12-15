/** @jest-environment node */

jest.mock('@/lib/db/derivationFacts', () => ({ getMeetingsOfBody: jest.fn() }));
jest.mock('@/lib/db/subject', () => ({ getMeetingsOfSubjects: jest.fn() }));
jest.mock('@/lib/cache/afterResponse', () => ({ revalidateAfterResponse: jest.fn() }));
// The write of a derivation; what a refusal is stays the real rule.
jest.mock('../persist', () => ({ ...jest.requireActual('../persist'), deriveAndPersist: jest.fn() }));

import { revalidateAfterResponse } from '@/lib/cache/afterResponse';
import { deriveAndPersist } from '../persist';
import { rederiveMeetingOnRequest } from '../rederive';
import type { DerivationOutput } from '../types';

const output = (issues: DerivationOutput['issues']): DerivationOutput => ({ attendance: [], votes: [], rollCall: [], events: [], issues });

describe('rederiveMeetingOnRequest', () => {
    beforeEach(() => jest.clearAllMocks());

    it('derives the meeting, and refreshes the pages of the city after the write', async () => {
        const written = output([{ code: 'INCOMPLETE_READ', source: 'decision', subjectId: 's1', params: {} }]);
        jest.mocked(deriveAndPersist).mockResolvedValue(written);

        await expect(rederiveMeetingOnRequest('argos', 'm1')).resolves.toBe(written);

        expect(deriveAndPersist).toHaveBeenCalledWith('argos', 'm1');
        expect(revalidateAfterResponse).toHaveBeenCalledWith({ tags: ['city:argos:meetings'] });
    });

    it('refreshes nothing after a refusal, which wrote nothing', async () => {
        jest.mocked(deriveAndPersist).mockResolvedValue(output([{ code: 'NO_STORED_FACTS', source: null, params: { missing: 2, total: 5 } }]));

        await rederiveMeetingOnRequest('argos', 'm1');

        expect(revalidateAfterResponse).not.toHaveBeenCalled();
    });

    it('throws the error of a failed derivation, so that the caller sees it', async () => {
        jest.mocked(deriveAndPersist).mockRejectedValue(new Error('connection lost'));
        await expect(rederiveMeetingOnRequest('argos', 'm1')).rejects.toThrow('connection lost');
    });
});
