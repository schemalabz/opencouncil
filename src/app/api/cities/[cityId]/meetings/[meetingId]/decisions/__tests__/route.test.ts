/** @jest-environment node */

jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { id: 'u1' } }) }));
jest.mock('@/lib/auth', () => ({ getCurrentUser: jest.fn(), withRight: jest.fn() }));
jest.mock('@/lib/db/decisions', () => ({ clearExtractedDataForMeeting: jest.fn() }));
jest.mock('@/lib/db/decisionLinks', () => ({
    saveDecision: jest.fn().mockResolvedValue({ id: 'd1' }),
    linkCandidate: jest.fn(),
    unlinkDecision: jest.fn(),
    resetReading: jest.fn(),
}));
jest.mock('@/lib/db/decisionCandidates', () => ({ dismissCandidate: jest.fn() }));
jest.mock('@/lib/derivation/rederive', () => ({ rederiveMeetingOnRequest: jest.fn() }));
jest.mock('@/lib/db/meetingDecisionsView', () => ({ getMeetingDecisionsView: jest.fn() }));

import { DELETE, GET, POST, PUT } from '@/app/api/cities/[cityId]/meetings/[meetingId]/decisions/route';
import { getCurrentUser, withRight } from '@/lib/auth';
import { getMeetingDecisionsView } from '@/lib/db/meetingDecisionsView';
import { ForbiddenError, NotFoundError } from '@/lib/api/errors';
import { resetReading, saveDecision, unlinkDecision } from '@/lib/db/decisionLinks';
import { dismissCandidate } from '@/lib/db/decisionCandidates';
import { DecisionWriteError } from '@/lib/utils/decisionWriteCause';
import { rederiveMeetingOnRequest } from '@/lib/derivation/rederive';

const put = (pdfUrl: string) => PUT(
    new Request('http://localhost/api/cities/athens/meetings/m1/decisions', {
        method: 'PUT',
        body: JSON.stringify({ subjectId: 's1', pdfUrl }),
    }),
    { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) },
);

describe('PUT decisions pdfUrl', () => {
    beforeEach(() => jest.clearAllMocks());

    it.each(['javascript:alert(1)', 'data:application/pdf;base64,AAAA', 'ftp://example.com/a.pdf', 'not a url'])(
        'refuses %s with 400', async (pdfUrl) => {
            const response = await put(pdfUrl);
            expect(response.status).toBe(400);
            expect(saveDecision).not.toHaveBeenCalled();
        });

    it('takes a Diavgeia document URL', async () => {
        const response = await put('https://diavgeia.gov.gr/doc/ΨΚΖ7ΩΗ5-ΑΡΚ');
        expect(response.status).toBe(200);
        expect(saveDecision).toHaveBeenCalledWith('athens', 'm1', expect.objectContaining({ pdfUrl: 'https://diavgeia.gov.gr/doc/ΨΚΖ7ΩΗ5-ΑΡΚ', createdById: 'u1' }));
    });
});

describe('POST decisions write failures', () => {
    const dismiss = () => POST(
        new Request('http://localhost/api/cities/athens/meetings/m1/decisions', {
            method: 'POST',
            body: JSON.stringify({ action: 'dismissCandidate', candidateId: 'c1' }),
        }),
        { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) },
    );

    beforeEach(() => jest.clearAllMocks());

    it('answers a refused write with 409 and its cause', async () => {
        (dismissCandidate as jest.Mock).mockRejectedValue(new DecisionWriteError({ code: 'candidateResolved' }, 'Candidate is already resolved'));

        const response = await dismiss();

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: 'Candidate is already resolved', code: 'candidateResolved' });
    });

    it('answers a subject or a candidate outside the meeting with 404 and its cause', async () => {
        (dismissCandidate as jest.Mock).mockRejectedValue(new DecisionWriteError({ code: 'candidateNotFound' }, 'Candidate not found'));
        expect((await dismiss()).status).toBe(404);

        (unlinkDecision as jest.Mock).mockRejectedValue(new DecisionWriteError({ code: 'subjectNotFound' }, 'Subject not found in this meeting'));
        const response = await DELETE(
            new Request('http://localhost/api/cities/athens/meetings/m1/decisions?subjectId=other', { method: 'DELETE' }),
            { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) },
        );
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: 'Subject not found in this meeting', code: 'subjectNotFound' });
    });

    it('answers any other failure with a 500 that does not carry its message', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        (dismissCandidate as jest.Mock).mockRejectedValue(new Error('Invalid `prisma.decisionCandidate.update()` invocation'));

        const response = await dismiss();

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'Failed to run the decision action' });
        expect(consoleError).toHaveBeenCalled();
        consoleError.mockRestore();
    });
});

describe('POST resetExtraction', () => {
    const reset = () => POST(
        new Request('http://localhost/api/cities/athens/meetings/m1/decisions', {
            method: 'POST',
            body: JSON.stringify({ action: 'resetExtraction', subjectId: 's1' }),
        }),
        { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) },
    );

    beforeEach(() => jest.clearAllMocks());

    it('clears the reading of the subject of the meeting, for a superadmin', async () => {
        jest.mocked(getCurrentUser).mockResolvedValue({ isSuperAdmin: true } as Awaited<ReturnType<typeof getCurrentUser>>);

        expect((await reset()).status).toBe(200);
        expect(resetReading).toHaveBeenCalledWith('athens', 'm1', 's1');
    });

    // The reset needs the `admin` right on the city, and no more.
    it('clears the reading for an administrator of the city', async () => {
        jest.mocked(getCurrentUser).mockResolvedValue({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);

        expect((await reset()).status).toBe(200);
        expect(resetReading).toHaveBeenCalledWith('athens', 'm1', 's1');
    });

    it('answers a subject outside the meeting with 404', async () => {
        jest.mocked(getCurrentUser).mockResolvedValue({ isSuperAdmin: true } as Awaited<ReturnType<typeof getCurrentUser>>);
        jest.mocked(resetReading).mockRejectedValueOnce(new DecisionWriteError({ code: 'subjectNotFound' }, 'Subject not found'));

        expect((await reset()).status).toBe(404);
    });
});

describe('POST rederive', () => {
    const rederive = () => POST(
        new Request('http://localhost/api/cities/athens/meetings/m1/decisions', { method: 'POST', body: JSON.stringify({ action: 'rederive' }) }),
        { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) },
    );

    beforeEach(() => jest.clearAllMocks());

    it('derives the meeting again and answers with the output, for a superadmin', async () => {
        jest.mocked(getCurrentUser).mockResolvedValue({ isSuperAdmin: true } as Awaited<ReturnType<typeof getCurrentUser>>);
        const output = { attendance: [], votes: [], rollCall: [], events: [], issues: [] };
        jest.mocked(rederiveMeetingOnRequest).mockResolvedValue(output);

        const response = await rederive();

        expect(response.status).toBe(200);
        expect(rederiveMeetingOnRequest).toHaveBeenCalledWith('athens', 'm1');
        expect(await response.json()).toEqual(output);
    });

    it('is refused to an administrator of the city', async () => {
        jest.mocked(getCurrentUser).mockResolvedValue({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);

        expect((await rederive()).status).toBe(403);
        expect(rederiveMeetingOnRequest).not.toHaveBeenCalled();
    });
});

describe('GET decisions', () => {
    const mockView = jest.mocked(getMeetingDecisionsView);
    const get = () => GET(
        new Request('http://localhost/api/cities/athens/meetings/m1/decisions'),
        { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) },
    );

    beforeEach(() => jest.clearAllMocks());

    it('answers with the view of the meeting', async () => {
        const view = { subjects: [], decisions: [], candidates: [], extractedData: [], derivation: { attendance: [], votes: [], rollCall: [], events: [], issues: [] } };
        mockView.mockResolvedValue(view as unknown as Awaited<ReturnType<typeof getMeetingDecisionsView>>);

        const response = await get();

        expect(response.status).toBe(200);
        expect(withRight).toHaveBeenCalledWith('records.read', { cityId: 'athens', councilMeetingId: 'm1' });
        expect(mockView).toHaveBeenCalledWith('athens', 'm1');
        expect(await response.json()).toEqual(view);
    });

    it.each([
        [true, ['ENTRY_DISAGREES', 'INCOMPLETE_READ']],
        [false, ['INCOMPLETE_READ']],
    ])('tells only a superadmin that a document differs from the entry (superadmin: %s)', async (isSuperAdmin, codes) => {
        const issues = [{ code: 'ENTRY_DISAGREES', source: 'manual' }, { code: 'INCOMPLETE_READ', source: 'decision' }];
        mockView.mockResolvedValue({ derivation: { issues } } as unknown as Awaited<ReturnType<typeof getMeetingDecisionsView>>);
        jest.mocked(getCurrentUser).mockResolvedValue({ isSuperAdmin } as unknown as Awaited<ReturnType<typeof getCurrentUser>>);

        const body = await (await get()).json();

        expect(body.derivation.issues.map((issue: { code: string }) => issue.code)).toEqual(codes);
    });

    it('reads nothing for a caller without the right to read the records', async () => {
        jest.mocked(withRight).mockRejectedValueOnce(new ForbiddenError('Not authorized'));

        const response = await get();

        expect(response.status).toBe(403);
        expect(mockView).not.toHaveBeenCalled();
    });

    it('answers a meeting that does not exist with 404', async () => {
        mockView.mockRejectedValue(new NotFoundError('Council meeting not found'));
        expect((await get()).status).toBe(404);
    });
});
