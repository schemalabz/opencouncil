import { NextRequest, NextResponse } from 'next/server';
import { getAdministrativeBodiesForCity, getPublicAdministrativeBodiesForCity, createAdministrativeBody } from '@/lib/db/administrativeBodies';
import { revalidateAfterBodyWrite } from '@/lib/administrativeBodyWrites';
import { isUserAuthorizedToEdit, withUserAuthorizedToEdit } from '@/lib/auth';
import { administrativeBodySchema } from '@/lib/zod-schemas/administrativeBody';
import { handleApiError } from '@/lib/api/errors';


export async function GET(request: NextRequest, props: { params: Promise<{ cityId: string }> }) {
    const params = await props.params;
    try {
        const { cityId } = params;

        // The route has no auth of its own (the proxy skips /api), so the
        // body's settings, with the addresses of its back office, go only to
        // an editor of the city: the body form in the city form edits them.
        // Everyone else, a body admin included, gets the public fields of
        // every body.
        const administrativeBodies = await isUserAuthorizedToEdit({ cityId })
            ? await getAdministrativeBodiesForCity(cityId)
            : await getPublicAdministrativeBodiesForCity(cityId);

        return NextResponse.json(administrativeBodies);
    } catch (error) {
        console.error('Error fetching administrative bodies:', error);
        return NextResponse.json(
            { error: 'Failed to fetch administrative bodies' },
            { status: 500 }
        );
    }
}

export async function POST(request: NextRequest, props: { params: Promise<{ cityId: string }> }) {
    const params = await props.params;
    try {
        await withUserAuthorizedToEdit({ cityId: params.cityId });
        const cityId = params.cityId;
        const { documentSendSettings, ...body } = administrativeBodySchema.parse(await request.json());

        const newBody = await createAdministrativeBody({ ...body, cityId }, documentSendSettings);
        await revalidateAfterBodyWrite(null, newBody);

        return NextResponse.json(newBody, { status: 201 });
    } catch (error) {
        return handleApiError(error, 'Failed to create administrative body');
    }
} 
