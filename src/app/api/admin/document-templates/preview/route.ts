import * as z from 'zod';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { BadRequestError, handleApiError } from '@/lib/api/errors';
import { templateProblems } from '@/lib/documents/catalog';
import { meetingContext } from '@/lib/documents/meetingContext';
import { renderDocument } from '@/lib/documents/render';
import { documentTemplateInputSchema } from '@/lib/zod-schemas/documentTemplate';

const previewRequestSchema = z.object({
    template: documentTemplateInputSchema,
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
});

/**
 * The DOCX of one meeting from a template, for the template page (#1036).
 * The template comes in the request, so the page shows a change before the
 * save. The render is the one of the export and of the email: `renderDocument`
 * with the context of the meeting. The one difference: each block starts with
 * an anchor, so the page can show the start of a block (#1131). Superadmin only.
 */
export async function POST(request: Request) {
    try {
        await withUserAuthorizedToEdit({});
        const { template, cityId, meetingId } = previewRequestSchema.parse(await request.json().catch(() => null));
        const problems = templateProblems(template);
        if (problems.length > 0) throw new BadRequestError(problems.join('. '));

        const docx = await renderDocument(template, meetingContext(cityId, meetingId), { anchors: true });
        return new Response(new Uint8Array(docx), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Cache-Control': 'no-store',
            },
        });
    } catch (error) {
        return handleApiError(error, 'Failed to render the document');
    }
}
