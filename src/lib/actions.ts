"use server"

import { env } from '@/env.mjs';
import { placeAutocomplete, placeDetails } from '@/lib/google/geo';
import type { PlaceAutocompleteBody, PlaceDetailsBody } from '@/lib/google/placesShape';
import { Result, createSuccess, createError } from '@/lib/result';

/**
 * The address lookups of the browser: the two Server Actions behind every
 * address field (src/lib/google-maps.ts wraps them). Server code calls
 * src/lib/google/geo.ts directly and does not come through here.
 *
 * Both pass Google's status through rather than collapsing it into an error
 * string. The caller needs it: it picks the user-facing message
 * (LocationSelector reads REQUEST_DENIED and OVER_QUERY_LIMIT), and it
 * decides whether this is an outage. A failed Result means that the action
 * failed, not that Google refused the request.
 */

/**
 * Server action to get place suggestions from Google Places API
 */
export async function getPlaceSuggestions(data: {
    input: string;
    cityName?: string;
    location?: string; // Format: "lat,lng"
    country?: string;  // ISO 3166-1 country to restrict results to (defaults to Greece)
    language?: string; // Response language (defaults to Greek)
}): Promise<Result<PlaceAutocompleteBody>> {
    const { input, cityName, location, country = 'gr', language = 'el' } = data;

    if (!input) {
        return createError('Input parameter is required');
    }

    try {
        // Make sure we have a Google API key
        if (!env.GOOGLE_API_KEY) {
            console.error('Google API key is not defined');
            return createError('API configuration error');
        }

        // With coordinates, bias the suggestions towards them. Without, fall
        // back to adding the city name to the text.
        const body = await placeAutocomplete({
            input: !location && cityName ? `${input}, ${cityName}` : input,
            near: location,
            country,
            language,
        });
        return createSuccess(body);
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error fetching place suggestions:', error);
        return createError(`Failed to fetch place suggestions: ${errorMessage}`);
    }
}

/**
 * Server action to get place details from Google Places API
 */
export async function getPlaceDetails(data: { placeId: string; language?: string }): Promise<Result<PlaceDetailsBody>> {
    const { placeId, language = 'el' } = data;

    if (!placeId) {
        return createError('placeId parameter is required');
    }

    try {
        // Make sure we have a Google API key
        if (!env.GOOGLE_API_KEY) {
            console.error('Google API key is not defined');
            return createError('API configuration error');
        }

        return createSuccess(await placeDetails({ placeId, language }));
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error fetching place details:', error);
        return createError(`Failed to fetch place details: ${errorMessage}`);
    }
}
