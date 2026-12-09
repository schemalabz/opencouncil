/** @jest-environment node */

/**
 * The browser wrapper of the address lookups, with the real Server Actions
 * behind it. The address fields read the wrapper's answer, so a pick that a
 * limit refused must arrive as `limitExceeded`: another suggestion fails the
 * same way, and the reader must be told to try again later.
 */

jest.mock('@/env.mjs', () => ({ env: { GOOGLE_API_KEY: 'test-google-key', DEPLOYMENT_ENV: 'production' } }));
const mockAdmitClient = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ admitClient: (...args: unknown[]) => mockAdmitClient(...args) }));
const mockPlaceDetails = jest.fn();
jest.mock('@/lib/google/geo', () => ({
    placeAutocomplete: jest.fn(),
    placeDetails: (...args: unknown[]) => mockPlaceDetails(...args),
}));

import { getPlaceDetails } from '../google-maps';

const OK_BODY = { status: 'OK', result: { formatted_address: 'Πατησίων 100, Αθήνα', geometry: { location: { lat: 37.99, lng: 23.73 } } } };

beforeEach(() => {
    jest.clearAllMocks();
    mockAdmitClient.mockResolvedValue(true);
    mockPlaceDetails.mockResolvedValue(OK_BODY);
    jest.spyOn(console, 'error').mockImplementation(() => { });
});
afterEach(() => jest.restoreAllMocks());

describe('getPlaceDetails, the browser wrapper', () => {
    it('is the place of a pick that Google answered', async () => {
        expect(await getPlaceDetails('abc', 'el')).toEqual({ ok: true, place: { text: 'Πατησίων 100, Αθήνα', coordinates: [23.73, 37.99] } });
        expect(mockPlaceDetails).toHaveBeenCalledWith({ placeId: 'abc', language: 'el' });
    });

    it('says that the limit is reached for a client past its cap', async () => {
        mockAdmitClient.mockResolvedValue(false);

        expect(await getPlaceDetails('abc', 'el')).toEqual({ ok: false, reason: 'limitExceeded' });
        expect(mockPlaceDetails).not.toHaveBeenCalled();
    });

    // src/lib/google/geo.ts answers a spent budget with the status of a spent quota.
    it('says that the limit is reached when the daily budget or the quota of Google is spent', async () => {
        mockPlaceDetails.mockResolvedValue({ status: 'OVER_QUERY_LIMIT' });

        expect(await getPlaceDetails('abc', 'el')).toEqual({ ok: false, reason: 'limitExceeded' });
    });

    it.each([
        ['a denied request', () => mockPlaceDetails.mockResolvedValue({ status: 'REQUEST_DENIED' })],
        ['a place without a point', () => mockPlaceDetails.mockResolvedValue({ status: 'OK', result: { formatted_address: 'Πατησίων 100' } })],
        ['a request that throws', () => mockPlaceDetails.mockRejectedValue(new TypeError('fetch failed'))],
    ])('is unavailable, and not past a limit, for %s', async (_what, fail) => {
        fail();

        expect(await getPlaceDetails('abc', 'el')).toEqual({ ok: false, reason: 'unavailable' });
    });
});
