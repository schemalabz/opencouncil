import { NextResponse } from 'next/server';
import { withRight } from '@/lib/auth';
import { ConflictError, handleApiError } from '@/lib/api/errors';
import { getMeetingDocumentTemplate } from '@/lib/db/documentTemplates';
import { missingFixedValues } from '@/lib/documents/catalog';
import { getMinutesData } from '@/lib/minutes/getMinutesData';
import type { MinutesJson } from '@/lib/minutes/types';
import { generateMinutesFileName } from '@/lib/export/download';
import { generateMinutesDocxBuffer } from '@/lib/export/meetings-server';
import { authorityHasDocument } from '@/lib/utils/authority';

export async function GET(
    request: Request,
    props: { params: Promise<{ cityId: string; meetingId: string }> }
) {
    const params = await props.params;
    try {
        await withRight('minutes.export', { cityId: params.cityId, councilMeetingId: params.meetingId });

        const data = await getMinutesData(params.cityId, params.meetingId);

        const hasDocument = authorityHasDocument(data.city, 'minutes');
        const { searchParams } = new URL(request.url);
        if (searchParams.get('format') === 'json') {
            // The minutes card names the values that the document of this body
            // prints without. Only the template says which sentences print.
            const json: MinutesJson = {
                ...data,
                missingFixedValues: hasDocument
                    ? missingFixedValues(await getMeetingDocumentTemplate(params.cityId, params.meetingId, 'minutes'), data.fixedSentences)
                    : [],
            };
            return NextResponse.json(json);
        }

        // The decisions page reads the JSON for its own tables. The document is
        // the part that a region does not get (authorityHasDocument).
        if (!hasDocument) {
            throw new ConflictError('The minutes are not available for a region');
        }

        // Default: return DOCX binary
        const buffer = await generateMinutesDocxBuffer(data);

        return new NextResponse(new Uint8Array(buffer), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': `attachment; filename="${generateMinutesFileName(params.cityId, params.meetingId)}"`,
            },
        });
    } catch (error) {
        return handleApiError(error, 'Failed to build the minutes');
    }
}
