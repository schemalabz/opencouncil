/** @jest-environment node */
const mockWithUserAuthorizedToEdit = jest.fn();
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: (...args: unknown[]) => mockWithUserAuthorizedToEdit(...args),
}));
const mockMeetingContext = jest.fn();
jest.mock('@/lib/documents/meetingContext', () => ({
    meetingContext: (...args: unknown[]) => mockMeetingContext(...args),
}));
const mockRenderDocument = jest.fn();
jest.mock('@/lib/documents/render', () => ({
    renderDocument: (...args: unknown[]) => mockRenderDocument(...args),
}));

import { ForbiddenError, NotFoundError } from '@/lib/api/errors';
import { POST } from '../route';

const committee = { name: 'Πρακτικά Επιτροπής', layout: 'plain', blocks: [{ type: 'rollCall' }, { type: 'subjects' }] };
const context = { head: jest.fn(), minutes: jest.fn(), transcript: jest.fn() };

const post = (body: unknown) => POST(new Request('https://opencouncil.gr/api/admin/document-templates/preview', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
}));

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockWithUserAuthorizedToEdit.mockResolvedValue(true);
    mockMeetingContext.mockReturnValue(context);
    mockRenderDocument.mockResolvedValue(Buffer.from('docx'));
});

afterEach(() => { jest.restoreAllMocks(); });

describe('POST /api/admin/document-templates/preview', () => {
    it('refuses a person who is not a superadmin, and renders nothing', async () => {
        mockWithUserAuthorizedToEdit.mockRejectedValue(new ForbiddenError('Not authorized'));

        const response = await post({ template: committee, cityId: 'chania', meetingId: 'dec10_2026' });

        expect(response.status).toBe(403);
        expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({});
        expect(mockRenderDocument).not.toHaveBeenCalled();
    });

    // G3 and G9: the template of the request, saved or not, through the render of the export and the email.
    it('answers with the DOCX of the meeting from the template of the request', async () => {
        const response = await post({ template: committee, cityId: 'chania', meetingId: 'dec10_2026' });

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toContain('wordprocessingml');
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('docx');
        expect(mockMeetingContext).toHaveBeenCalledWith('chania', 'dec10_2026');
        expect(mockRenderDocument).toHaveBeenCalledWith(committee, context, { anchors: true });
    });

    it('names the faults of a template that cannot print, and renders nothing', async () => {
        const response = await post({
            template: { ...committee, blocks: [{ type: 'subjectList' }, { type: 'signatures' }] },
            cityId: 'chania',
            meetingId: 'dec10_2026',
        });

        expect(response.status).toBe(400);
        const { error } = await response.json();
        expect(error).toContain('the block "subjectList" needs the block "subjects"');
        expect(error).toContain('the block "signatures" does not exist');
        expect(mockRenderDocument).not.toHaveBeenCalled();
    });

    it.each([
        ['no meeting', { template: committee, cityId: 'chania' }],
        ['a template with no block', { template: { ...committee, blocks: [] }, cityId: 'chania', meetingId: 'dec10_2026' }],
        ['a body that is not JSON', 'not json'],
    ])('refuses a request with %s', async (_what, body) => {
        const response = await post(body);

        expect(response.status).toBe(400);
        expect(mockRenderDocument).not.toHaveBeenCalled();
    });

    it('answers 404 for a meeting that does not exist', async () => {
        mockRenderDocument.mockRejectedValue(new NotFoundError('Meeting not found'));

        const response = await post({ template: committee, cityId: 'chania', meetingId: 'none' });

        expect(response.status).toBe(404);
    });
});
