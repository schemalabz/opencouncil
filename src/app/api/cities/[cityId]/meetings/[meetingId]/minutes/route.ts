import { NextResponse } from 'next/server';
import { withRight, withUserAuthorizedToEdit } from '@/lib/auth';
import { ConflictError, handleApiError } from '@/lib/api/errors';
import { getMeetingDocumentTemplate } from '@/lib/db/documentTemplates';
import { missingFixedValues } from '@/lib/documents/catalog';
import { markClassification } from '@/lib/minutes/classification';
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

        const { searchParams } = new URL(request.url);
        // The preview of a superadmin asks for marks: `classification` for the
        // class of each speech, `blocks` for the start of each block of the
        // template (#1131). The marks are bookmarks in the same document, and
        // no other request gets them.
        const marks = new Set(searchParams.get('marks')?.split(','));
        if (marks.size > 0) await withUserAuthorizedToEdit({});

        const data = await getMinutesData(params.cityId, params.meetingId);

        const hasDocument = authorityHasDocument(data.city, 'minutes');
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

        const buffer = await generateMinutesDocxBuffer(
            marks.has('classification') ? markClassification(data) : data,
            { anchors: marks.has('blocks') },
        );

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
