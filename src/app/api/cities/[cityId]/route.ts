import { NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { uploadFile } from '@/lib/s3'
import { STORED_IMAGE_KINDS } from '@/lib/utils/imageUpload';
import { deleteCity, getCity, updateCityGeometry } from '@/lib/db/cities'
import { assertDemoChangeAllowed, editCityDirect } from '@/lib/db/citiesAdmin'
import { deleteVoiceDataWithoutConsent } from '@/lib/db/voiceprintsDelete'
import { parseBoundaryInput } from '@/lib/utils/geojson'
import { upsertCityMessage, deleteCityMessage } from '@/lib/db/cityMessages'
import { isUserAuthorizedToEdit, getCurrentUser } from '@/lib/auth'
import { updateCityRequestFormDataSchema } from '@/lib/zod-schemas/city'
import { parseFormData, readFormData } from '@/lib/api/form-data-parser'
import { CITY_SETTINGS_KEYS, CITY_SUPERADMIN_KEYS, type CityUpdateData } from '@/lib/db/types/city'
import { definedFields } from '@/lib/utils/pickFields'
import { handleApiError, notAuthorizedErrorResponse } from '@/lib/api/errors'
import { revalidateAfterCityWrite } from '@/lib/cityWrites'

export async function GET(request: Request, props: { params: Promise<{ cityId: string }> }) {
    const params = await props.params;
    const city = await getCity(params.cityId, { includeGeometry: true });

    if (!city) {
        return NextResponse.json({ error: 'City not found' }, { status: 404 });
    }

    console.log('API returning city with geometry:', city);

    return NextResponse.json(city);
}

export async function PUT(request: Request, props: { params: Promise<{ cityId: string }> }) {
    const params = await props.params;
    const authorizedToEdit = await isUserAuthorizedToEdit({ cityId: params.cityId })
    if (!authorizedToEdit) {
        return notAuthorizedErrorResponse(Boolean(await getCurrentUser()));
    }

    // Check if user is superadmin (required for status changes)
    const currentUser = await getCurrentUser()
    const isSuperAdmin = currentUser?.isSuperAdmin ?? false

    try {
        const formData = await readFormData(request);
        const {
            removeLogoImage,
            // CityMessage is a separate entity, handled after the city update
            hasMessage,
            messageEmoji,
            messageTitle,
            messageDescription,
            messageCallToActionText,
            messageCallToActionUrl,
            messageCallToActionExternal,
            messageIsActive,
            ...data
        } = parseFormData(formData, updateCityRequestFormDataSchema);

        // `editCityDirect` checks the demo rule again inside the write. This early
        // call keeps a refused save from uploading a logo first.
        if (isSuperAdmin) {
            await assertDemoChangeAllowed(params.cityId, { status: data.status, realm: data.realm });
        }

        // Upload logo if provided
        let logoImageUrl: string | undefined = undefined
        if (data.logoImage) {
            try {
                const result = await uploadFile(data.logoImage, { prefix: STORED_IMAGE_KINDS.cityLogo.prefix })
                logoImageUrl = result.url
            } catch (error) {
                console.error('Error uploading file:', error)
                return NextResponse.json({ error: 'Failed to upload file' }, { status: 500 })
            }
        }

        // A city admin must not make a city a customer, or move it to another
        // realm (tenant) or language: those fields are for a superadmin only.
        const updateData: CityUpdateData = {
            ...definedFields(data, CITY_SETTINGS_KEYS),
            ...(logoImageUrl !== undefined
                ? { logoImage: logoImageUrl }
                : removeLogoImage
                    ? { logoImage: null }
                    : {}),
            ...(isSuperAdmin && definedFields(data, CITY_SUPERADMIN_KEYS)),
        }

        // Boundary paste: validate before touching anything so a bad polygon
        // fails the whole request instead of half-applying the update.
        let boundary: ReturnType<typeof parseBoundaryInput> | null = null;
        if (data.geometry) {
            boundary = parseBoundaryInput(data.geometry);
            if (!boundary.ok) {
                return NextResponse.json({ error: `Invalid boundary GeoJSON: ${boundary.error}` }, { status: 400 });
            }
        }

        const { city, before } = await editCityDirect(params.cityId, updateData);

        if (boundary?.ok) {
            await updateCityGeometry(params.cityId, boundary.geometry);
        }

        // The message editor is a superadmin tool, so only a superadmin's
        // request writes the message. Any other request leaves it as it is.
        if (isSuperAdmin && hasMessage !== undefined) {
            try {
                if (hasMessage && messageEmoji && messageTitle && messageDescription) {
                    // Upsert message (create or update - overwrites existing)
                    await upsertCityMessage(params.cityId, {
                        emoji: messageEmoji,
                        title: messageTitle,
                        description: messageDescription,
                        callToActionText: messageCallToActionText || null,
                        callToActionUrl: messageCallToActionUrl || null,
                        callToActionExternal: messageCallToActionExternal,
                        isActive: messageIsActive
                    });
                } else if (!hasMessage) {
                    await deleteCityMessage(params.cityId);
                }
            } catch (error) {
                console.error('Error handling city message:', error);
                // Don't return error here, as city was updated successfully
                // Just log the message operation failure
            }
        }

        // Revalidate cache after successful operations
        try {
            revalidateAfterCityWrite(city, {
                discoveryChanged: Boolean(boundary?.ok) || city.status !== before.status || city.realm !== before.realm,
                blocking: false,
            });
            revalidateTag(`city:${params.cityId}:message`, 'max');
            revalidatePath(`/${params.cityId}`, "layout");
        } catch (error) {
            console.error('Error revalidating cache:', error);
            // Don't return error here, as the main operations were successful
        }

        return NextResponse.json(city);
    } catch (error) {
        return handleApiError(error, 'Failed to update city');
    }
}

export async function DELETE(request: Request, props: { params: Promise<{ cityId: string }> }) {
    const params = await props.params;
    const authorizedToDelete = await isUserAuthorizedToEdit({})
    if (!authorizedToDelete) {
        return notAuthorizedErrorResponse(Boolean(await getCurrentUser()));
    }
    await deleteCity(params.cityId);
    // Not the 'max' profile: with it, Next's own cache (dev, or a build
    // without the Valkey handler) serves the old list one more time, and the
    // proxy and the city layout then accept the deleted id.
    revalidateTag('cities:all', { expire: 0 });
    await deleteVoiceDataWithoutConsent({ cityId: params.cityId }, `city ${params.cityId} deleted`);
    return NextResponse.json({ message: 'City deleted successfully' })
}