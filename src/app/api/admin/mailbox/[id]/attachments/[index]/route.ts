import { withUserAuthorizedToEdit } from '@/lib/auth';
import { NotFoundError, handleApiError } from '@/lib/api/errors';
import { holdsEmails } from '@/lib/deployment';
import { getHeldAttachment } from '@/lib/email/heldEmails';

/** One attachment of a held email, as a download. Superadmin only, and not on production. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; index: string }> }) {
    try {
        await withUserAuthorizedToEdit({});
        const { id, index } = await params;
        const file = holdsEmails() && /^\d{1,2}$/.test(index) ? await getHeldAttachment(id, Number(index)) : null;
        if (!file) throw new NotFoundError('Attachment not found');
        return new Response(new Uint8Array(file.bytes), {
            headers: {
                'Content-Type': file.contentType,
                'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    } catch (error) {
        return handleApiError(error, 'Failed to read the attachment');
    }
}
