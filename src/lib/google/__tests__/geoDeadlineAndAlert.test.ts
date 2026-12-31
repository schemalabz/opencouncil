/** @jest-environment node */

/**
 * Two numbers of src/lib/google/geo.ts that no other test holds: the
 * deadline of a request to Google, and the window of the outage alert.
 */

jest.mock('@/env.mjs', () => ({ env: { GOOGLE_API_KEY: 'test-google-key', DEPLOYMENT_ENV: 'production' } }));
const mockAlert = jest.fn();
jest.mock('@/lib/discord-core', () => ({ sendErrorAdminAlert: (...args: unknown[]) => mockAlert(...args) }));
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: async () => ({ ok: true }) }));
const mockClaimAlertWindow = jest.fn();
jest.mock('@/lib/cache/alertWindow', () => ({ claimAlertWindow: (...args: unknown[]) => mockClaimAlertWindow(...args) }));

import { geocode, placeAutocomplete, placeDetails } from '../geo';

const fetchMock = jest.fn();
const googleReplies = (body: unknown) => fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
    jest.clearAllMocks();
    mockClaimAlertWindow.mockResolvedValue(true);
    global.fetch = fetchMock;
    jest.spyOn(console, 'log').mockImplementation(() => { });
    jest.spyOn(console, 'error').mockImplementation(() => { });
});
afterEach(() => jest.restoreAllMocks());

describe('the deadline of a request to Google', () => {
    it.each([
        ['suggestions', () => placeAutocomplete({ input: 'Πατησίων', country: 'gr', language: 'el' })],
        ['details', () => placeDetails({ placeId: 'abc', language: 'el' })],
        ['geocoding', () => geocode({ address: 'Πατησίων 100' })],
    ])('is five seconds for %s', async (_what, ask) => {
        googleReplies({ status: 'ZERO_RESULTS' });
        const deadline = jest.spyOn(AbortSignal, 'timeout');

        await ask();

        expect(deadline).toHaveBeenCalledWith(5000);
        expect(fetchMock.mock.calls[0][1]?.signal).toBe(deadline.mock.results[0].value);
    });
});

describe('the outage alert', () => {
    it('claims one window of ten minutes for each operation and status', async () => {
        googleReplies({ status: 'REQUEST_DENIED' });

        await geocode({ address: 'Πατησίων 100' });
        await placeDetails({ placeId: 'abc', language: 'el' });

        expect(mockClaimAlertWindow.mock.calls).toEqual([
            ['google-places:outage:geocoding:REQUEST_DENIED', 600],
            ['google-places:outage:details:REQUEST_DENIED', 600],
        ]);
    });

    it('sends no second alert for geocoding inside the window', async () => {
        googleReplies({ status: 'OVER_QUERY_LIMIT' });
        mockClaimAlertWindow.mockResolvedValueOnce(true).mockResolvedValue(false);

        await geocode({ address: 'Πατησίων 100' });
        await geocode({ address: 'Πατησίων 102' });

        expect(mockAlert).toHaveBeenCalledTimes(1);
        expect(mockAlert.mock.calls[0][0]).toMatchObject({ category: 'infra', kind: 'places-outage', subject: 'geocoding/OVER_QUERY_LIMIT' });
    });
});
