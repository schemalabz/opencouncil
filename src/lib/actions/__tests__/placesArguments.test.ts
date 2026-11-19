/** @jest-environment node */

/**
 * The arguments of the two address lookups. A Server Action is a public
 * endpoint, so each argument has a shape and a maximum length, and a call
 * with a bad argument must not count against the client or reach Google.
 */

jest.mock('@/env.mjs', () => ({ env: { GOOGLE_API_KEY: 'test-google-key', DEPLOYMENT_ENV: 'production' } }));
const mockAdmitClient = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ admitClient: (...args: unknown[]) => mockAdmitClient(...args) }));
const mockAutocomplete = jest.fn();
const mockPlaceDetails = jest.fn();
jest.mock('@/lib/google/geo', () => ({
    placeAutocomplete: (...args: unknown[]) => mockAutocomplete(...args),
    placeDetails: (...args: unknown[]) => mockPlaceDetails(...args),
}));

import { getPlaceDetails, getPlaceSuggestions } from '../places';

beforeEach(() => {
    jest.clearAllMocks();
    mockAdmitClient.mockResolvedValue(true);
    mockAutocomplete.mockResolvedValue({ status: 'ZERO_RESULTS' });
    mockPlaceDetails.mockResolvedValue({ status: 'NOT_FOUND' });
});

describe('getPlaceDetails arguments', () => {
    it.each([
        ['a place id longer than an id of Google', { placeId: 'p'.repeat(513) }],
        ['an empty place id', { placeId: '   ' }],
        ['a place id that is not a text', { placeId: { length: 3 } }],
        ['a language that is not a tag', { placeId: 'abc', language: 'el&key=x' }],
    ])('refuses %s before it counts or asks', async (_what, data) => {
        const result = await getPlaceDetails(data as never);

        expect(result.success).toBe(false);
        expect(mockAdmitClient).not.toHaveBeenCalled();
        expect(mockPlaceDetails).not.toHaveBeenCalled();
    });

    it('looks up a place id of the longest length, in the language that the field sends', async () => {
        const placeId = 'p'.repeat(512);

        const result = await getPlaceDetails({ placeId, language: 'fr' });

        expect(result.success).toBe(true);
        expect(mockPlaceDetails).toHaveBeenCalledWith({ placeId, language: 'fr' });
    });
});

describe('getPlaceSuggestions arguments', () => {
    it('refuses a city name longer than a name before it counts or asks', async () => {
        const result = await getPlaceSuggestions({ input: 'Πατησίων', cityName: 'α'.repeat(101) });

        expect(result.success).toBe(false);
        expect(mockAdmitClient).not.toHaveBeenCalled();
        expect(mockAutocomplete).not.toHaveBeenCalled();
    });

    it('asks for a text and a city name of the longest lengths', async () => {
        const input = 'α'.repeat(200);
        const cityName = 'β'.repeat(100);

        const result = await getPlaceSuggestions({ input, cityName });

        expect(result.success).toBe(true);
        expect(mockAutocomplete).toHaveBeenCalledWith(expect.objectContaining({ input: `${input}, ${cityName}` }));
    });
});
