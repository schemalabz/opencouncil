import { NextRequest, NextResponse, after } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { editAdministrativeBody, editAdministrativeBodyContacts, deleteAdministrativeBody, getBodyPageRow } from '@/lib/db/administrativeBodies';
import { confirmDecisionConventions } from '@/lib/db/administrativeBodiesInternal';
import { getCityRealm } from '@/lib/db/cityRealm';
import { cityListTags } from '@/lib/db/cityListing';
import { upcomingMeetingsTag } from '@/lib/db/meetings';
import { landingSubjectsTag } from '@/lib/db/subject';
import { rederiveMeetingsOfBody } from '@/lib/derivation/rederive';
import { hasRight, withRight } from '@/lib/auth';
import { administrativeBodyContactsSchema, administrativeBodySchema, confirmConventionsRequestSchema } from '@/lib/zod-schemas/administrativeBody';
import { handleApiError } from '@/lib/api/errors';

/**
 * The discriminator of updateAdministrativeBodyRequestSchema, read before any
 * parse so the right is checked first. A flag that is neither absent nor
 * `false` is a confirmation, and one that is not `true` fails its parse on
 * the flag.
 */
function isConventionsConfirmation(body: unknown): boolean {
    if (typeof body !== 'object' || body === null) return false;
    const flag = (body as { confirmConventions?: unknown }).confirmConventions;
    return flag !== undefined && flag !== false;
}

export async function PUT(
    request: NextRequest,
    props: { params: Promise<{ cityId: string, bodyId: string }> }
) {
    const params = await props.params;
    try {
        const body: unknown = await request.json();

        // Each write checks its own right. Confirming the conventions is the
        // records keeper's: it carries only the conventions, and the writer
        // stamps who confirmed them. The contacts are the body admin's. The
        // rest of the body is the city admin's.
        if (isConventionsConfirmation(body)) {
            await withRight('records.edit', { cityId: params.cityId, administrativeBodyId: params.bodyId });
            // A malformed body throws a ZodError, which the handler below answers 400.
            const { decisionConventions } = confirmConventionsRequestSchema.parse(body);
            const confirmed = await confirmDecisionConventions(params.bodyId, decisionConventions);
            revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
            // Through after(): a body can hold hundreds of meetings, and the
            // person waits for none of them.
            after(() => rederiveMeetingsOfBody(params.bodyId));
            return NextResponse.json(confirmed);
        }

        // An admin of the body, not of the city, changes the YouTube channel,
        // the document send settings and, on a secondary body, the updates
        // switch, and nothing else (#828, #874, #829). The page of the body
        // sends those fields alone, for an admin of the city as well.
        // A request with any other field is a full update, which answers 400
        // without the required fields rather than 200 with nothing written.
        const contactsOnly = typeof body === 'object' && body !== null && Object.keys(body).every(key => key in administrativeBodyContactsSchema.shape);
        if (contactsOnly || !(await hasRight('admin', { cityId: params.cityId }))) {
            await withRight('admin', { cityId: params.cityId, administrativeBodyId: params.bodyId });
            const { youtubeChannelUrl, documentSendSettings, notificationBehavior } = administrativeBodyContactsSchema.parse(body);
            const updatedBody = await editAdministrativeBodyContacts(params.bodyId, { youtubeChannelUrl, notificationBehavior }, documentSendSettings);
            revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
            return NextResponse.json(updatedBody);
        }

        // A malformed body throws a ZodError, which the handler below answers 400.
        const { name, name_en, type, tier, youtubeChannelUrl, notificationBehavior, showUnreviewedTranscript, diavgeiaUnitIds, place, documentSendSettings } = administrativeBodySchema.parse(body);

        const previous = await getBodyPageRow(params.cityId, params.bodyId);
        // A field that the request leaves out keeps its value.
        const updatedBody = await editAdministrativeBody(params.bodyId, {
            name,
            name_en,
            type,
            tier,
            youtubeChannelUrl,
            notificationBehavior,
            showUnreviewedTranscript,
            diavgeiaUnitIds,
            place,
        }, documentSendSettings);

        revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
        revalidatePath(`/${params.cityId}/people`);
        // A new tier moves the meetings of the body, and its members, to the
        // other tier (#829): every list that reads the tier learns it now, the
        // city's route to the public lists with them. A new type changes the
        // labels and the rules of a youth council.
        if (previous && (previous.tier !== updatedBody.tier || previous.type !== updatedBody.type)) {
            revalidateTag(`city:${params.cityId}:meetings`, 'max');
            revalidateTag(`city:${params.cityId}:people`, 'max');
            revalidateTag(`city:${params.cityId}:basic`, 'max');
            revalidatePath(`/${params.cityId}`, 'layout');
            const realm = await getCityRealm(params.cityId);
            if (realm) {
                [...cityListTags(realm), landingSubjectsTag(realm), upcomingMeetingsTag(realm)].forEach(tag => revalidateTag(tag, 'max'));
            }
        }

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
        await deleteAdministrativeBody(params.bodyId, params.cityId);
        revalidateTag(`city:${params.cityId}:administrativeBodies`, 'max');
        revalidatePath(`/${params.cityId}/people`);
        return new NextResponse(null, { status: 204 });
    } catch (error) {
        return handleApiError(error, 'Failed to delete administrative body');
    }
} 