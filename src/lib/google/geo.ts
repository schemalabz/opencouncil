import 'server-only';

import { env } from '@/env.mjs';
import { claimAlertWindow } from '@/lib/cache/alertWindow';
import { sendErrorAdminAlert } from '@/lib/discord-core';
import { claimSharedBudget, type SharedBudget } from '@/lib/rate-limit/publicWork';
import type { GeocodeBody, PlaceAutocompleteBody, PlaceDetailsBody } from './placesShape';

/**
 * Every request the app makes to Google's Places and Geocoding APIs. Each
 * one is billed, so they leave from this module only: one place holds the
 * key, and one place can count them.
 *
 * The functions answer with Google's own body. Google reports a failure in
 * the `status` field of a 200 answer, and the callers decide on it.
 *
 * Each kind of request has a daily budget (src/lib/rate-limit/publicWork.ts).
 * A request past it does not leave: the function answers with the status
 * that Google itself gives for a spent quota, so every caller already
 * handles it. The limiter tells the team; the outage alert below is for
 * what Google says, and stays silent.
 */

/** The status of a lookup that did not leave because its budget is spent. Google's own word for a spent quota. */
export const LOOKUP_LIMIT_STATUS = 'OVER_QUERY_LIMIT';

async function budgetSpent(budget: SharedBudget): Promise<boolean> {
    return !(await claimSharedBudget(budget)).ok;
}

const SPENT = { status: LOOKUP_LIMIT_STATUS, error_message: 'The daily budget of this lookup is spent' };

// The radius of the bias around a point, in metres (40km): wide enough for
// the largest municipality, so a suggestion is near the city and not across
// the country.
const NEAR_RADIUS_METERS = 40000;

const REQUEST_TIMEOUT_MS = 5000;

/**
 * A GET to the Places API. It uses fetch, not axios: an AxiosError prints its
 * request config, with the API key and the text that a reader typed, and a
 * failed fetch names neither.
 */
async function getPlacesJson<Body>(endpoint: 'autocomplete' | 'details', params: Record<string, string | number>): Promise<Body> {
    const query = new URLSearchParams(Object.entries(params).map(([name, value]) => [name, String(value)]));
    const response = await fetch(`https://maps.googleapis.com/maps/api/place/${endpoint}/json?${query}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Google Places ${endpoint} answered HTTP ${response.status}`);
    return response.json() as Promise<Body>;
}

// Google answers 200 with the failure in a status field, so a dead API key
// throws nowhere in the stack. onRequestError never fires, the address field
// just stops returning results, and the notification signup breaks in silence.
// An expired key did exactly that in production.
//
// These two statuses mean the integration itself is down, not that the query
// found nothing. REQUEST_DENIED covers an expired, revoked or restricted key.
const ALERTING_STATUSES = new Set(['REQUEST_DENIED', 'OVER_QUERY_LIMIT']);

// One alert per operation and status in this window. While Google refuses,
// every lookup fails the same way: each pause in a reader's typing, and
// each municipality of a search that names a place. One alert says it.
const OUTAGE_ALERT_WINDOW_S = 10 * 60;

async function alertOnPlacesOutage(
    operation: 'suggestions' | 'details' | 'geocoding',
    status: string,
    errorMessage?: string
): Promise<void> {
    if (!ALERTING_STATUSES.has(status)) return;

    const message = `Google Places ${operation} returned ${status}${errorMessage ? `: ${errorMessage}` : ''}. Address search is down.`;

    // Match search/hits.ts: keep preview and local runs out of the team channel.
    if (env.DEPLOYMENT_ENV !== 'production') {
        console.warn(`[Places] ${message}`);
        return;
    }

    if (!(await claimAlertWindow(`google-places:outage:${operation}:${status}`, OUTAGE_ALERT_WINDOW_S))) return;

    await sendErrorAdminAlert({
        source: 'Google Places',
        error: message,
        context: { operation, status },
    });
}

export interface PlaceAutocompleteParams {
    input: string;
    /** A point to bias the suggestions towards, as "lat,lng". */
    near?: string;
    /** ISO 3166-1 country to restrict the suggestions to. */
    country: string;
    language: string;
}

/** Address suggestions for a typed text (Places Autocomplete). */
export async function placeAutocomplete({ input, near, country, language }: PlaceAutocompleteParams): Promise<PlaceAutocompleteBody> {
    if (await budgetSpent('google-places-autocomplete')) return { ...SPENT, predictions: [] };
    const body = await getPlacesJson<PlaceAutocompleteBody>('autocomplete', {
        input,
        components: `country:${country}`,
        language,
        key: env.GOOGLE_API_KEY,
        ...(near && { location: near, radius: NEAR_RADIUS_METERS }),
    });
    console.log(`[Google] places autocomplete: ${body.status}`);

    if (body.status !== 'OK' && body.status !== 'ZERO_RESULTS') {
        console.error('Google Places API returned non-OK status:', body.status);
        await alertOnPlacesOutage('suggestions', body.status, body.error_message);
    }
    return body;
}

/** The address and the point of one suggestion (Places Details). */
export async function placeDetails({ placeId, language }: { placeId: string; language: string }): Promise<PlaceDetailsBody> {
    if (await budgetSpent('google-places-details')) return SPENT;
    const body = await getPlacesJson<PlaceDetailsBody>('details', {
        place_id: placeId,
        fields: 'geometry,formatted_address,name,address_components',
        language,
        key: env.GOOGLE_API_KEY,
    });
    console.log(`[Google] places details: ${body.status}`);

    if (body.status !== 'OK') {
        console.error('Google Places Details API returned non-OK status:', body.status);
        await alertOnPlacesOutage('details', body.status, body.error_message);
    }
    return body;
}

/**
 * One Geocoding request: an address to a point (`address`, `region`), or a
 * point to an address (`latlng`, `result_type`). The parameters are
 * Google's own; the key is added here.
 */
export async function geocode(params: Record<string, string>): Promise<GeocodeBody> {
    if (await budgetSpent('google-geocoding')) return { ...SPENT, results: [] };
    const query = new URLSearchParams({ ...params, key: env.GOOGLE_API_KEY ?? '' });
    const body = (await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${query}`).then((r) => r.json())) as GeocodeBody;
    console.log(`[Google] geocode: ${body.status}`);
    if (body.status) await alertOnPlacesOutage('geocoding', body.status, body.error_message);
    return body;
}
