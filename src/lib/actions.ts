"use server"

import * as z from 'zod';
import { env } from '@/env.mjs';
import { LOOKUP_LIMIT_STATUS, placeAutocomplete, placeDetails } from '@/lib/google/geo';
import { admitClient } from '@/lib/rate-limit/request';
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
 *
 * A Server Action is a public endpoint, and each call here is a billed
 * request to Google. So both check their arguments and count the calls of
 * one client (admitClient). A client past its cap gets the status of a
 * spent quota, which the address fields already word. The user agent
 * decides nothing here: these fields are in the middle of the signup, and
 * a browser that looks like a program must still get its suggestions.
 */

const suggestionsInput = z.object({
    input: z.string().trim().min(1).max(200),
    cityName: z.string().trim().max(100).optional(),
    // "lat,lng"
    location: z.string().regex(/^-?\d{1,3}(\.\d+)?,-?\d{1,3}(\.\d+)?$/).optional(),
    country: z.string().regex(/^[a-zA-Z]{2}$/).default('gr'),
    language: z.string().regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/).default('el'),
});

const detailsInput = z.object({
    placeId: z.string().trim().min(1).max(512),
    language: suggestionsInput.shape.language,
});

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
    if (!data?.input) {
        return createError('Input parameter is required');
    }
    const parsed = suggestionsInput.safeParse(data);
    if (!parsed.success) {
        return createError('Invalid lookup parameters');
    }
    const { input, cityName, location, country, language } = parsed.data;

    try {
        if (!(await admitClient('places-autocomplete'))) {
            return createSuccess({ status: LOOKUP_LIMIT_STATUS, predictions: [] });
        }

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
    if (!data?.placeId) {
        return createError('placeId parameter is required');
    }
    const parsed = detailsInput.safeParse(data);
    if (!parsed.success) {
        return createError('Invalid lookup parameters');
    }
    const { placeId, language } = parsed.data;

    try {
        if (!(await admitClient('places-details'))) {
            return createSuccess({ status: LOOKUP_LIMIT_STATUS });
        }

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
