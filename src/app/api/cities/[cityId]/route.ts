import { NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { uploadFile } from '@/lib/s3'
import { STORED_IMAGE_KINDS } from '@/lib/utils/imageUpload';
import { deleteCity, getCity, updateCityGeometry } from '@/lib/db/cities'
import { assertDemoChangeAllowed, editCityDirect } from '@/lib/db/citiesAdmin'
import { deleteVoiceDataWithoutConsent } from '@/lib/db/voiceprintsDelete'
import { parseBoundaryInput } from '@/lib/utils/geojson'
import { upsertCityMessage, deleteCityMessage } from '@/lib/db/cityMessages'
import { isUserAuthorizedToEdit, getCurrentUser, hasRight } from '@/lib/auth'
import { updateCityRequestFormDataSchema } from '@/lib/zod-schemas/city'
import { parseFormData, readFormData } from '@/lib/api/form-data-parser'
import { CityUpdateData } from '@/lib/db/types/city'
import { handleApiError, notAuthorizedErrorResponse } from '@/lib/api/errors'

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

    const city = await getCity(params.cityId);
    if (!city) {
        return NextResponse.json({ error: 'City not found' }, { status: 404 });
    }
    // The status and the language are tenant-level: the admin of the realm
    // sets them when they onboard a city, and a city admin must not make
    // their city a customer. The realm itself names the tenant, so only a
    // superadmin moves a city to another one.
    const realmAdmin = await hasRight('admin', { realm: city.realm });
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
        // The check reads the fields this request may write, as the write does.
        if (realmAdmin) {
            await assertDemoChangeAllowed(params.cityId, { status: data.status, realm: isSuperAdmin ? data.realm : undefined });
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

        // Build update data
        const updateData: CityUpdateData = {
            ...(data.name !== undefined && { name: data.name }),
            ...(data.name_en !== undefined && { name_en: data.name_en }),
            ...(data.name_municipality !== undefined && { name_municipality: data.name_municipality }),
            ...(data.name_municipality_en !== undefined && { name_municipality_en: data.name_municipality_en }),
            ...(data.timezone !== undefined && { timezone: data.timezone }),
            ...(logoImageUrl !== undefined
                ? { logoImage: logoImageUrl }
                : removeLogoImage
                    ? { logoImage: null }
                    : {}),
            ...(data.supportsNotifications !== undefined && { supportsNotifications: data.supportsNotifications }),
            ...(data.consultationsEnabled !== undefined && { consultationsEnabled: data.consultationsEnabled }),
            ...(data.highlightCreationPermission !== undefined && { highlightCreationPermission: data.highlightCreationPermission }),
            ...(data.diavgeiaUid !== undefined && { diavgeiaUid: data.diavgeiaUid || null }),
        }

        if (realmAdmin && data.status !== undefined) {
            updateData.status = data.status
        }
        if (realmAdmin && data.language !== undefined) {
            updateData.language = data.language
        }
        if (isSuperAdmin && data.realm !== undefined) {
            updateData.realm = data.realm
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

        const city = await editCityDirect(params.cityId, updateData);

        if (boundary?.ok) {
            await updateCityGeometry(params.cityId, boundary.geometry);
        }

        // A request that says nothing about the message leaves it as it is.
        if (hasMessage !== undefined) {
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
            revalidateTag(`city:${params.cityId}:basic`, 'max');
            revalidateTag(`city:${params.cityId}:message`, 'max');
            revalidateTag('cities:all', 'max');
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
    try {
        // deleteCity checks the right of the admin of the city's realm.
        await deleteCity(params.cityId);
    } catch (error) {
        return handleApiError(error, 'Failed to delete city');
    }
    // Not the 'max' profile: with it, Next's own cache (dev, or a build
    // without the Valkey handler) serves the old list one more time, and the
    // proxy and the city layout then accept the deleted id.
    revalidateTag('cities:all', { expire: 0 });
    await deleteVoiceDataWithoutConsent({ cityId: params.cityId }, `city ${params.cityId} deleted`);
    return NextResponse.json({ message: 'City deleted successfully' })
}