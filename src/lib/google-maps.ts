import { getPlaceSuggestions as fetchPlaceSuggestions, getPlaceDetails as fetchPlaceDetails } from './actions/places';
import { LOOKUP_LIMIT_STATUS, placeFrom, suggestionsFrom, type PlacePoint, type PlaceSuggestionsResult } from '@/lib/google/placesShape';

export type { PlaceSuggestion, PlaceSuggestionsResult } from '@/lib/google/placesShape';

export type LatLng = {
    lat: number;
    lng: number;
};

/**
 * Get place suggestions based on input text
 * Uses location-based search to restrict results to the selected city area
 */
export async function getPlaceSuggestions(
    input: string,
    cityName?: string,
    cityCoordinates?: [number, number], // In format [lng, lat]
    geocoding?: { country: string; language: string } // Country/language restriction (defaults to Greece server-side)
): Promise<PlaceSuggestionsResult> {
    if (!input || input.trim().length < 2) {
        return { data: [] };
    }

    try {
        // Call the server action with the appropriate parameters
        const result = await fetchPlaceSuggestions({
            input: input.trim(),
            cityName,
            ...(geocoding && { country: geocoding.country, language: geocoding.language }),
            // Pass coordinates if available (format: "lat,lng")
            ...(cityCoordinates && {
                location: `${cityCoordinates[1]},${cityCoordinates[0]}`, // Convert [lng, lat] to "lat,lng"
            })
        });

        // Check if the server action failed
        if (!result.success) {
            console.error('Error getting place suggestions:', result.error);
            return {
                data: [],
                error: {
                    type: 'API_ERROR',
                    message: result.error,
                    status: 'UNKNOWN'
                }
            };
        }

        return suggestionsFrom(result.data);
    } catch (error) {
        console.error('Error fetching place suggestions:', error);
        return {
            data: [],
            error: {
                type: 'NETWORK_ERROR',
                message: error instanceof Error ? error.message : 'Network error occurred'
            }
        };
    }
}

/**
 * The point of a picked suggestion, or why there is none. `limitExceeded`:
 * the cap of this client or the daily budget refused the lookup, so the
 * reader should try again later, not pick another suggestion.
 */
export type PlaceDetailsResult =
    | { ok: true; place: PlacePoint }
    | { ok: false; reason: 'limitExceeded' | 'unavailable' };

const UNAVAILABLE: PlaceDetailsResult = { ok: false, reason: 'unavailable' };

/**
 * Get place details from a place ID
 */
export async function getPlaceDetails(placeId: string, language?: string): Promise<PlaceDetailsResult> {
    if (!placeId) {
        return UNAVAILABLE;
    }

    try {
        // Call the server action to get place details
        const result = await fetchPlaceDetails({ placeId, ...(language && { language }) });

        // Check if the server action failed
        if (!result.success) {
            console.error('Error getting place details:', result.error);
            return UNAVAILABLE;
        }
        if (result.data.status === LOOKUP_LIMIT_STATUS) return { ok: false, reason: 'limitExceeded' };

        const place = placeFrom(result.data);
        if (!place) {
            console.error('Error getting place details:', result.data.status);
            return UNAVAILABLE;
        }
        return { ok: true, place };
    } catch (error) {
        console.error('Error fetching place details:', error);
        return UNAVAILABLE;
    }
}
