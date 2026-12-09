import { NextRequest, NextResponse } from 'next/server';
import { geocode } from '@/lib/google/geo';
import { isRefusedLookup } from '@/lib/google/placesShape';
import { admitPerson } from '@/lib/rate-limit/request';
import { retryAfterHeader } from '@/lib/api/errors';
import { getRealm } from '@/lib/realm.server';
import { getRealmGeocoding } from '@/lib/realm';

// Geocode a free-text address (Google Geocoding, biased to the request's realm) so search can
// fly the map to it. The key stays server-side.
//
// Each call is a billed request to Google, and the only caller is the landing
// map's address box. So a program is refused, and one client has a cap.
export const dynamic = 'force-dynamic';

/** Longer than any address a person types; bounds what reaches Google. */
const MAX_ADDRESS_LENGTH = 200;

export async function GET(req: NextRequest) {
    const q = req.nextUrl.searchParams.get('q')?.trim();
    if (!q) return NextResponse.json({ error: 'Missing q' }, { status: 400 });
    if (q.length > MAX_ADDRESS_LENGTH) return NextResponse.json({ error: 'q is too long' }, { status: 400 });

    const admission = await admitPerson('geocode');
    if (!admission.ok) {
        const headers = admission.reason === 'cap' ? retryAfterHeader(admission.retryAfterMs) : undefined;
        return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers });
    }

    const { country, language } = getRealmGeocoding(await getRealm());

    try {
        const data = await geocode({ address: q, region: country, language });
        const result = data.results?.[0];
        if (data.status !== 'OK' || !result) {
            // ZERO_RESULTS = address not found. OVER_QUERY_LIMIT = a limit refused the lookup:
            // our daily budget or Google's quota. The limiter or the outage alert already
            // reported it once. Anything else (REQUEST_DENIED — Geocoding API not enabled on
            // the key, …) is a key/config problem.
            if (data.status !== 'ZERO_RESULTS' && !isRefusedLookup(data)) {
                console.error('Geocode error:', data.status, data.error_message);
            }
            return NextResponse.json({ status: data.status ?? 'NO_RESULTS' });
        }
        const { lat, lng } = result.geometry.location;
        return NextResponse.json({ lng, lat, formatted: result.formatted_address });
    } catch (error) {
        console.error('Geocode error:', error);
        return NextResponse.json({ error: 'Geocode failed' }, { status: 502 });
    }
}
