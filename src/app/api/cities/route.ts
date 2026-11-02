import { NextResponse, NextRequest } from 'next/server'
import { revalidateTag } from 'next/cache'
import { createCity, getCities, updateCityGeometry } from '@/lib/db/cities'
import { assertDemoAllowed } from '@/lib/db/citiesAdmin'
import { parseBoundaryInput } from '@/lib/utils/geojson'
import { uploadFile } from '@/lib/s3'
import { STORED_IMAGE_KINDS } from '@/lib/utils/imageUpload';
import { getAdminRealms } from '@/lib/auth'
import { citiesListQuerySchema, createCityFormDataSchema, newCityData } from '@/lib/zod-schemas/city'
import { parseFormData, readFormData } from '@/lib/api/form-data-parser'
import { ForbiddenError, handleApiError } from '@/lib/api/errors'

export async function GET(req: NextRequest) {
    try {
        const { searchParams } = req.nextUrl;
        const { includeUnlisted } = citiesListQuerySchema.parse(
            Object.fromEntries(searchParams.entries())
        );

        // getCities answers by the session. With includeUnlisted: 401 with no
        // session, every city for a superadmin, the public ones plus the
        // administered ones for a city admin. Without it: the public list.
        const cities = await getCities({ includeNonPublic: includeUnlisted });

        return NextResponse.json(cities);
    } catch (error) {
        return handleApiError(error, 'An unexpected error occurred');
    }
}

export async function POST(request: Request) {
    try {
        // A superadmin adds a city to any realm, a realm admin to their own.
        // createCity checks again; this check runs before the logo upload.
        const realms = await getAdminRealms();
        const formData = await readFormData(request);
        const { geometry, logoImage, ...fields } = parseFormData(formData, createCityFormDataSchema);
        if (realms && !realms.includes(fields.realm)) {
            throw new ForbiddenError(`You do not administer the realm ${fields.realm}`);
        }

        // Boundary paste: validate before any side effects (logo upload, insert).
        let boundary: ReturnType<typeof parseBoundaryInput> | null = null;
        if (geometry) {
            boundary = parseBoundaryInput(geometry);
            if (!boundary.ok) {
                return NextResponse.json({ error: `Invalid boundary GeoJSON: ${boundary.error}` }, { status: 400 });
            }
        }

        // `createCity` checks the demo rule again inside the write. This early
        // call keeps a refused create from uploading a logo first.
        if (fields.status === 'demo') {
            await assertDemoAllowed({ realm: fields.realm });
        }

        const result = await uploadFile(logoImage, {
            prefix: STORED_IMAGE_KINDS.cityLogo.prefix,
            useCdn: true
        });
        const logoImageUrl = result.url;

        const city = await createCity(newCityData({ ...fields, logoImage: logoImageUrl }));

        if (boundary?.ok) {
            await updateCityGeometry(city.id, boundary.geometry);
        }

        // Bust the all-cities caches so the new city is immediately visible —
        // notably the list of isCityOfRealm, which the proxy and the [cityId]
        // layout use to validate slugs. Not the 'max' profile: with it, Next's
        // own cache (dev, or a build without the Valkey handler) serves the old
        // list one more time, and the old list is a 404 for the new city.
        revalidateTag('cities:all', { expire: 0 });

        return NextResponse.json(city);
    } catch (error) {
        return handleApiError(error, 'Failed to create city');
    }
}