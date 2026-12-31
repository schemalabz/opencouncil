/** @jest-environment node */

jest.mock('@/lib/db/derivationFacts', () => ({ getMeetingsOfBody: jest.fn() }));
jest.mock('@/lib/db/subject', () => ({ getMeetingsOfSubjects: jest.fn() }));
jest.mock('@/lib/cache/afterResponse', () => ({ revalidateAfterResponse: jest.fn() }));
// The write of a derivation; what a refusal is stays the real rule.
jest.mock('../persist', () => ({ ...jest.requireActual('../persist'), deriveAndPersist: jest.fn() }));

import { revalidateAfterResponse } from '@/lib/cache/afterResponse';
import { getMeetingsOfBody } from '@/lib/db/derivationFacts';
import { deriveAndPersist } from '../persist';
import { rederiveMeetingOnRequest, rederiveMeetingsOfBody } from '../rederive';
import type { DerivationOutput } from '../types';

const output = (issues: DerivationOutput['issues']): DerivationOutput => ({ attendance: [], votes: [], rollCall: [], events: [], issues });
const refusal = output([{ code: 'NO_ROLL_CALL', source: null, params: { reason: 'noRollCall' } }]);

describe('rederiveMeetingOnRequest', () => {
    beforeEach(() => jest.clearAllMocks());

    it('derives the meeting, and refreshes the pages of the city after the write', async () => {
        const written = output([{ code: 'INCOMPLETE_READ', source: 'decision', subjectId: 's1', params: {} }]);
        jest.mocked(deriveAndPersist).mockResolvedValue(written);

        await expect(rederiveMeetingOnRequest('argos', 'm1')).resolves.toBe(written);

        expect(deriveAndPersist).toHaveBeenCalledWith('argos', 'm1');
        expect(revalidateAfterResponse).toHaveBeenCalledWith({ tags: ['city:argos:meetings'] });
    });

    it('refreshes the pages also after a refusal, which can clear the rows of a removed document', async () => {
        jest.mocked(deriveAndPersist).mockResolvedValue(refusal);

        await rederiveMeetingOnRequest('argos', 'm1');

        expect(revalidateAfterResponse).toHaveBeenCalledWith({ tags: ['city:argos:meetings'] });
    });

    it('throws the error of a failed derivation, so that the caller sees it', async () => {
        jest.mocked(deriveAndPersist).mockRejectedValue(new Error('connection lost'));
        await expect(rederiveMeetingOnRequest('argos', 'm1')).rejects.toThrow('connection lost');
    });
});

describe('rederiveMeetingsOfBody', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        jest.mocked(getMeetingsOfBody).mockResolvedValue([{ cityId: 'argos', id: 'm1' }, { cityId: 'argos', id: 'm2' }]);
    });

    it('refreshes the pages of the city one time, after the last meeting', async () => {
        jest.mocked(deriveAndPersist).mockResolvedValue(output([]));

        await rederiveMeetingsOfBody('council');

        expect(jest.mocked(deriveAndPersist).mock.calls).toEqual([['argos', 'm1'], ['argos', 'm2']]);
        expect(jest.mocked(revalidateAfterResponse).mock.calls).toEqual([[{ tags: ['city:argos:meetings'] }]]);
        expect(jest.mocked(revalidateAfterResponse).mock.invocationCallOrder[0])
            .toBeGreaterThan(jest.mocked(deriveAndPersist).mock.invocationCallOrder[1]);
    });

    it('refreshes the pages also after refusals, which can clear the rows of a removed document', async () => {
        jest.mocked(deriveAndPersist).mockResolvedValue(refusal);

        await rederiveMeetingsOfBody('council');

        expect(jest.mocked(revalidateAfterResponse).mock.calls).toEqual([[{ tags: ['city:argos:meetings'] }]]);
    });

    it('refreshes nothing when every derivation fails', async () => {
        const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.mocked(deriveAndPersist).mockRejectedValue(new Error('connection lost'));

        await rederiveMeetingsOfBody('council');

        expect(revalidateAfterResponse).not.toHaveBeenCalled();
        logged.mockRestore();
    });

    it('refreshes the pages for the meetings that were written when another one fails', async () => {
        const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.mocked(deriveAndPersist).mockResolvedValueOnce(output([])).mockRejectedValueOnce(new Error('connection lost'));

        await rederiveMeetingsOfBody('council');

        expect(logged).toHaveBeenCalledTimes(1);
        expect(revalidateAfterResponse).toHaveBeenCalledTimes(1);
        logged.mockRestore();
    });
});
