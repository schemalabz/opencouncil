import { NextRequest, NextResponse, after } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { editAdministrativeBody, editAdministrativeBodyContacts, deleteAdministrativeBody } from '@/lib/db/administrativeBodies';
import { revalidateAfterBodyWrite } from '@/lib/administrativeBodyWrites';
import { confirmDecisionConventions } from '@/lib/db/administrativeBodiesInternal';
import { rederiveMeetingsOfBody } from '@/lib/derivation/rederive';
import { isUserAuthorizedToEdit, withUserAuthorizedToEdit } from '@/lib/auth';
import { administrativeBodyContactsSchema, updateAdministrativeBodyRequestSchema } from '@/lib/zod-schemas/administrativeBody';
import { handleApiError } from '@/lib/api/errors';


export async function PUT(
    request: NextRequest,
    props: { params: Promise<{ cityId: string, bodyId: string }> }
) {
    const params = await props.params;
    try {
        const body = await request.json();

        // An admin of the body, not of the city, changes the YouTube channel,
        // the document send settings and, on a secondary body, the updates
        // switch, and nothing else (#828, #874, #829). The page of the body
        // sends those fields alone, for an admin of the city as well.
        // A request with any other field is a full update, which answers 400
        // without the required fields rather than 200 with nothing written.
        const contactsOnly = !!body && typeof body === 'object' && Object.keys(body).every(key => key in administrativeBodyContactsSchema.shape);
        if (contactsOnly || !(await isUserAuthorizedToEdit({ cityId: params.cityId }))) {
            await withUserAuthorizedToEdit({ cityId: params.cityId, administrativeBodyId: params.bodyId });
            const { documentSendSettings, ...contacts } = administrativeBodyContactsSchema.parse(body);
            const updatedBody = await editAdministrativeBodyContacts(params.bodyId, contacts, documentSendSettings);
            revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
            return NextResponse.json(updatedBody);
        }

        // A malformed body throws a ZodError, which the handler below answers 400.
        const parsed = updateAdministrativeBodyRequestSchema.parse(body);

        // Confirming the conventions is its own write: it carries only the
        // conventions, and the writer stamps who confirmed them.
        if (parsed.confirmConventions === true) {
            const confirmed = await confirmDecisionConventions(params.bodyId, parsed.decisionConventions);
            revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
            // Through after(): a body can hold hundreds of meetings, and the
            // person waits for none of them.
            after(() => rederiveMeetingsOfBody(params.bodyId));
            return NextResponse.json(confirmed);
        }

        // A field that the request leaves out keeps its value.
        const { documentSendSettings, ...edit } = parsed;
        const { before, body: updatedBody } = await editAdministrativeBody(params.bodyId, edit, documentSendSettings);
        await revalidateAfterBodyWrite(before, updatedBody);

        return NextResponse.json(updatedBody);
    } catch (error) {
        return handleApiError(error, 'Failed to update administrative body');
    }
}

export async function DELETE(
    request: NextRequest,
    props: { params: Promise<{ cityId: string, bodyId: string }> }
) {
    const params = await props.params;
    try {
        await withUserAuthorizedToEdit({});
        await deleteAdministrativeBody(params.bodyId);
        revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
        revalidatePath(`/${params.cityId}/people`);
        return new NextResponse(null, { status: 204 });
    } catch (error) {
        return handleApiError(error, 'Failed to delete administrative body');
    }
} 