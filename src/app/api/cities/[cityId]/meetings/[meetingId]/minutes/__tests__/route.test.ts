/** @jest-environment node */

/**
 * A region gets the tables of the decisions page and no minutes document
 * (#993). The JSON feeds the tables, so it stays. The DOCX is the document.
 */
const mockWithRight = jest.fn();
const mockWithUserAuthorizedToEdit = jest.fn();
const mockGetMinutesData = jest.fn();
const mockGenerateMinutesDocxBuffer = jest.fn();
const mockGenerateMinutesDocxWithAnchors = jest.fn();
const mockGetMeetingDocumentTemplate = jest.fn();

jest.mock('@/lib/auth', () => ({
    withRight: (...args: unknown[]) => mockWithRight(...args),
    withUserAuthorizedToEdit: (...args: unknown[]) => mockWithUserAuthorizedToEdit(...args),
}));
jest.mock('@/lib/minutes/getMinutesData', () => ({
    getMinutesData: (...args: unknown[]) => mockGetMinutesData(...args),
}));
jest.mock('@/lib/export/meetings-server', () => ({
    generateMinutesDocxBuffer: (...args: unknown[]) => mockGenerateMinutesDocxBuffer(...args),
    generateMinutesDocxWithAnchors: (...args: unknown[]) => mockGenerateMinutesDocxWithAnchors(...args),
}));

jest.mock('@/lib/db/documentTemplates', () => ({
    getMeetingDocumentTemplate: (...args: unknown[]) => mockGetMeetingDocumentTemplate(...args),
}));

import { GET } from '../route';
import { ForbiddenError } from '@/lib/api/errors';
import { decodeBlockTypes } from '@/lib/export/download';
import { MINUTES_TEMPLATE } from '@/lib/documents/templates';

const props = { params: Promise.resolve({ cityId: 'thessalia', meetingId: 'mar4_2026' }) };
const URL_BASE = 'https://opencouncil.gr/api/cities/thessalia/meetings/mar4_2026/minutes';
const dataOf = (authorityType: 'municipality' | 'region') => ({ city: { authorityType }, subjects: [] });

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockWithRight.mockResolvedValue(true);
    mockWithUserAuthorizedToEdit.mockResolvedValue(true);
    mockGenerateMinutesDocxBuffer.mockResolvedValue(Buffer.from('docx'));
    mockGenerateMinutesDocxWithAnchors.mockResolvedValue({ buffer: Buffer.from('docx with anchors'), blockTypes: ['rollCall', 'subjects'] });
    mockGetMeetingDocumentTemplate.mockResolvedValue(MINUTES_TEMPLATE);
});

afterEach(() => { jest.restoreAllMocks(); });

describe('GET /api/cities/[cityId]/meetings/[meetingId]/minutes', () => {
    it('returns the DOCX of a municipality', async () => {
        mockGetMinutesData.mockResolvedValue(dataOf('municipality'));

        const response = await GET(new Request(URL_BASE), props);

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toContain('wordprocessingml');
        expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="minutes-thessalia-mar4_2026.docx"');
        expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('docx');
        expect(mockGenerateMinutesDocxBuffer).toHaveBeenCalledTimes(1);
        // The export: no mark of the speeches, no anchor of the blocks
        expect(mockGenerateMinutesDocxBuffer).toHaveBeenCalledWith(dataOf('municipality'));
        expect(mockGenerateMinutesDocxWithAnchors).not.toHaveBeenCalled();
        expect(response.headers.has('X-Document-Blocks')).toBe(false);
        expect(mockWithUserAuthorizedToEdit).not.toHaveBeenCalled();
    });

    // #1132, G3: the preview of a superadmin shows the class of each speech.
    describe('the classification marks', () => {
        const speech = { type: 'speaker', speakerName: 'Α', party: null, partyLabel: null, role: null, text: 'Λόγος', timestamp: 0, debugStatus: 'VOTE' };
        const minutes = { ...dataOf('municipality'), preambleEntries: [speech], epilogueEntries: [] };
        const marked = () => GET(new Request(`${URL_BASE}?marks=classification`), props);

        beforeEach(() => { mockGetMinutesData.mockResolvedValue(minutes); });

        it('gives a superadmin the same document with a mark on each speech', async () => {
            const response = await marked();

            expect(response.status).toBe(200);
            // No target: the right on everything, which only a superadmin holds
            expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({});
            expect(mockGenerateMinutesDocxBuffer).toHaveBeenCalledWith({ ...minutes, preambleEntries: [{ ...speech, bookmark: 'cls_VOTE_0' }] });
        });

        // #1131, G3: the preview of a superadmin lists the blocks of the template.
        it('gives a superadmin the anchors of the blocks, with or without the marks of the speeches', async () => {
            expect((await GET(new Request(`${URL_BASE}?marks=blocks`), props)).status).toBe(200);
            expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({});
            expect(mockGenerateMinutesDocxWithAnchors).toHaveBeenLastCalledWith(minutes);

            expect((await GET(new Request(`${URL_BASE}?marks=classification,blocks`), props)).status).toBe(200);
            expect(mockGenerateMinutesDocxWithAnchors).toHaveBeenLastCalledWith({ ...minutes, preambleEntries: [{ ...speech, bookmark: 'cls_VOTE_0' }] });
            expect(mockGenerateMinutesDocxBuffer).not.toHaveBeenCalled();
        });

        // The preview names each anchor from this answer: the file and the types are of one read of the template.
        it('gives the types of the blocks with the file that has their anchors', async () => {
            const response = await GET(new Request(`${URL_BASE}?marks=blocks`), props);

            expect(response.headers.get('X-Document-Blocks')).toBe('rollCall,subjects');
            expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('docx with anchors');
            expect(mockGetMeetingDocumentTemplate).not.toHaveBeenCalled();
        });

        // A template stores a type as free text. A header takes no Greek letter, and a comma must not split a type.
        it('encodes a type that a header cannot hold as it is', async () => {
            mockGenerateMinutesDocxWithAnchors.mockResolvedValue({ buffer: Buffer.from('docx'), blockTypes: ['θέματα', 'a,b'] });

            const response = await GET(new Request(`${URL_BASE}?marks=blocks`), props);

            expect(response.status).toBe(200);
            expect(decodeBlockTypes(response.headers.get('X-Document-Blocks'))).toEqual(['θέματα', 'a,b']);
        });

        it.each(['blocks', 'classification,blocks', 'other,blocks'])('refuses the marks "%s" to any other person with 403', async marks => {
            mockWithUserAuthorizedToEdit.mockRejectedValue(new ForbiddenError());

            const response = await GET(new Request(`${URL_BASE}?marks=${marks}`), props);

            expect(response.status).toBe(403);
            expect(mockGenerateMinutesDocxBuffer).not.toHaveBeenCalled();
            expect(mockGenerateMinutesDocxWithAnchors).not.toHaveBeenCalled();
        });

        it('gives a request with no marks the document as the export saves it, with no check for a superadmin', async () => {
            const response = await GET(new Request(URL_BASE), props);

            expect(response.status).toBe(200);
            expect(mockWithUserAuthorizedToEdit).not.toHaveBeenCalled();
            expect(mockGenerateMinutesDocxBuffer).toHaveBeenCalledWith(minutes);
        });

        it.each(['other', '', 'Blocks'])('reads only «classification» and «blocks» as a request for the marks, not "%s"', async marks => {
            const response = await GET(new Request(`${URL_BASE}?marks=${marks}`), props);

            expect(response.status).toBe(200);
            expect(mockWithUserAuthorizedToEdit).not.toHaveBeenCalled();
            expect(mockGenerateMinutesDocxBuffer).toHaveBeenCalledWith(minutes);
        });

        it('refuses any other person with 403, before it reads the minutes', async () => {
            mockWithUserAuthorizedToEdit.mockRejectedValue(new ForbiddenError());

            const response = await marked();

            expect(response.status).toBe(403);
            expect(mockGetMinutesData).not.toHaveBeenCalled();
            expect(mockGenerateMinutesDocxBuffer).not.toHaveBeenCalled();
        });
    });

    it('refuses the DOCX of a region with 409 and renders nothing', async () => {
        mockGetMinutesData.mockResolvedValue(dataOf('region'));

        const response = await GET(new Request(URL_BASE), props);

        expect(response.status).toBe(409);
        expect(mockGenerateMinutesDocxBuffer).not.toHaveBeenCalled();
    });

    it('returns the JSON of a region, which the decisions page reads', async () => {
        mockGetMinutesData.mockResolvedValue(dataOf('region'));

        const response = await GET(new Request(`${URL_BASE}?format=json`), props);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ...dataOf('region'), missingFixedValues: [] });
        // A region has no minutes document, so no template says what prints.
        expect(mockGetMeetingDocumentTemplate).not.toHaveBeenCalled();
    });

    describe('the values that the fixed sentences print without (#1036)', () => {
        const fixedSentences = {
            invitation: { text: 'Κατόπιν της πρόσκλησης, συνήλθε.', missing: ['invitationProtocol', 'presidentName'] },
            quorumStart: { text: 'Αφού διαπιστώθηκε η απαρτία, κηρύχθηκε η έναρξη της συνεδρίασης.', missing: ['presidentName', 'sessionNumber'] },
        };
        const json = async () => (await GET(new Request(`${URL_BASE}?format=json`), props)).json();

        beforeEach(() => { mockGetMinutesData.mockResolvedValue({ ...dataOf('municipality'), fixedSentences }); });

        it('names nothing when the template of the body prints no fixed sentence', async () => {
            expect((await json()).missingFixedValues).toEqual([]);
            expect(mockGetMeetingDocumentTemplate).toHaveBeenCalledWith('thessalia', 'mar4_2026', 'minutes');
        });

        it('names the missing values of the sentences that the template of the body prints', async () => {
            mockGetMeetingDocumentTemplate.mockResolvedValue({ ...MINUTES_TEMPLATE, blocks: [{ type: 'invitationParagraph' }, { type: 'subjects' }] });
            expect((await json()).missingFixedValues).toEqual(['invitationProtocol', 'presidentName']);

            mockGetMeetingDocumentTemplate.mockResolvedValue({ ...MINUTES_TEMPLATE, blocks: [{ type: 'invitationParagraph' }, { type: 'quorumStart' }] });
            expect((await json()).missingFixedValues).toEqual(['invitationProtocol', 'presidentName', 'sessionNumber']);
        });

        // #1050, G3: the signature block of the built-in template names a missing secretary.
        it('names the missing values of the signers', async () => {
            mockGetMinutesData.mockResolvedValue({ ...dataOf('municipality'), signers: { presiding: null, secretary: null, missing: ['secretary'] } });
            expect((await json()).missingFixedValues).toEqual(['secretary']);
        });

        it('keeps the minutes as they are beside the list', async () => {
            expect(await json()).toEqual({ ...dataOf('municipality'), fixedSentences, missingFixedValues: [] });
        });
    });
});
