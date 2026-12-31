import { NextResponse } from 'next/server';
import { withRight, withUserAuthorizedToEdit } from '@/lib/auth';
import { ConflictError, handleApiError } from '@/lib/api/errors';
import { getMeetingDocumentTemplate } from '@/lib/db/documentTemplates';
import { missingFixedValues } from '@/lib/documents/catalog';
import { markClassification } from '@/lib/minutes/classification';
import { getMinutesData } from '@/lib/minutes/getMinutesData';
import type { MinutesJson } from '@/lib/minutes/types';
import { encodeBlockTypes, generateMinutesFileName, MINUTES_BLOCKS_HEADER } from '@/lib/export/download';
import { generateMinutesDocxBuffer, generateMinutesDocxWithAnchors } from '@/lib/export/meetings-server';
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
        // no other document has them. Any other value asks for no mark.
        const marks = new Set(searchParams.get('marks')?.split(','));
        const classification = marks.has('classification');
        const anchors = marks.has('blocks');
        if (classification || anchors) await withUserAuthorizedToEdit({});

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

        const minutes = classification ? markClassification(data) : data;
        // The types of the blocks go with the file that has their anchors: the
        // preview names each anchor from this answer, not from a second read.
        const { buffer, blockTypes } = anchors
            ? await generateMinutesDocxWithAnchors(minutes)
            : { buffer: await generateMinutesDocxBuffer(minutes), blockTypes: null };

        return new NextResponse(new Uint8Array(buffer), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': `attachment; filename="${generateMinutesFileName(params.cityId, params.meetingId)}"`,
                ...(blockTypes && { [MINUTES_BLOCKS_HEADER]: encodeBlockTypes(blockTypes) }),
            },
        });
    } catch (error) {
        return handleApiError(error, 'Failed to build the minutes');
    }
}
