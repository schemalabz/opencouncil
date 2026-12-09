import type { ApiResult } from '@/lib/result';
import type { Location } from '@/lib/types/onboarding';

/**
 * The parts of Google's Places and Geocoding answers that the app reads,
 * and how it reads them. Pure, so the browser wrapper (src/lib/google-maps.ts)
 * and the server (src/lib/google/geo.ts and its callers) agree on one reading.
 *
 * Google answers 200 with the outcome in `status`, so every body carries one.
 */

// Google's own word for a spent quota, so that Google's refusal and ours read the same.
const LOOKUP_LIMIT_STATUS = 'OVER_QUERY_LIMIT';

/**
 * The answer of a lookup that one of our limits refused, so that the lookup
 * did not leave: a spent daily budget, or a client past its cap.
 */
export function refusedLookup(): { status: typeof LOOKUP_LIMIT_STATUS } {
    return { status: LOOKUP_LIMIT_STATUS };
}

/**
 * Whether a limit refused the lookup: one of ours, or Google's own quota.
 * The limiter or the outage alert reported the refusal once already, so a
 * reader does not report it again.
 */
export function isRefusedLookup(answer: { status?: string } | undefined): boolean {
    return answer?.status === LOOKUP_LIMIT_STATUS;
}

export interface PlaceAutocompleteBody {
    status: string;
    error_message?: string;
    predictions?: { place_id: string; description: string }[];
}

export interface PlaceDetailsBody {
    status: string;
    error_message?: string;
    result?: {
        formatted_address: string;
        geometry?: { location?: { lat: number; lng: number } };
    };
}

export interface GeocodeBody {
    status?: string;
    error_message?: string;
    results?: { formatted_address: string; geometry: { location: { lat: number; lng: number } } }[];
}

export type PlaceSuggestion = {
    id: string;
    text: string;
    placeId: string;
};

// Error type for API failures
export type PlaceSuggestionsError = {
    type: 'API_ERROR' | 'NETWORK_ERROR';
    message: string;
    status?: string;
};

// Result type that can either be suggestions or an error
export type PlaceSuggestionsResult = ApiResult<PlaceSuggestion[], PlaceSuggestionsError>;

/** A picked place: its address and its point as [lng, lat]. */
export type PlacePoint = Pick<Location, 'text' | 'coordinates'>;

/** The suggestions of an autocomplete answer. ZERO_RESULTS is an empty list, every other failed status is an error. */
export function suggestionsFrom(body: PlaceAutocompleteBody): PlaceSuggestionsResult {
    if (body.status !== 'OK') {
        if (body.status === 'ZERO_RESULTS') return { data: [] };
        return {
            data: [],
            error: {
                type: 'API_ERROR',
                message: `Google API error: ${body.status}${body.error_message ? `: ${body.error_message}` : ''}`,
                status: body.status,
            },
        };
    }
    if (!Array.isArray(body.predictions)) return { data: [] };
    return {
        data: body.predictions.map((prediction) => ({
            id: prediction.place_id,
            placeId: prediction.place_id,
            text: prediction.description,
        })),
    };
}

/** The place of a details answer, or null when the lookup failed or the place has no point. */
export function placeFrom(body: PlaceDetailsBody): PlacePoint | null {
    if (body.status !== 'OK') return null;
    const location = body.result?.geometry?.location;
    if (!body.result || !location) return null;
    return { text: body.result.formatted_address, coordinates: [location.lng, location.lat] };
}
