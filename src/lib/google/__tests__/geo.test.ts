/** @jest-environment node */
jest.mock('@/env.mjs', () => ({ env: { GOOGLE_API_KEY: 'test-google-key', DEPLOYMENT_ENV: 'production' } }));
const mockAlert = jest.fn();
jest.mock('@/lib/discord-core', () => ({ sendErrorAdminAlert: (...args: unknown[]) => mockAlert(...args) }));
const mockBudget = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: (...args: unknown[]) => mockBudget(...args) }));
jest.mock('@/lib/cache/alertWindow', () => ({ claimAlertWindow: async () => true }));

import { geocode, placeAutocomplete, placeDetails } from '../geo';

const fetchMock = jest.fn();
const spent = { ok: false, cap: { name: 'all', key: 'k', max: 1, windowMs: 1 }, retryAfterMs: 1000 };

beforeEach(() => {
    jest.clearAllMocks();
    mockBudget.mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
    jest.spyOn(console, 'log').mockImplementation(() => { });
    jest.spyOn(console, 'error').mockImplementation(() => { });
});
afterEach(() => jest.restoreAllMocks());

describe('the budget of each Google request', () => {
    it('counts each kind of request against its own budget', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: 'ZERO_RESULTS' }) });

        await placeAutocomplete({ input: 'Πατησίων', country: 'gr', language: 'el' });
        await placeDetails({ placeId: 'abc', language: 'el' });
        await geocode({ address: 'Πατησίων 100' });

        expect(mockBudget.mock.calls).toEqual([
            ['google-places-autocomplete'],
            ['google-places-details'],
            ['google-geocoding'],
        ]);
    });

    it('sends nothing to Google once a budget is spent, and answers as a spent quota', async () => {
        mockBudget.mockResolvedValue(spent);

        const suggestions = await placeAutocomplete({ input: 'Πατησίων', country: 'gr', language: 'el' });
        const details = await placeDetails({ placeId: 'abc', language: 'el' });
        const point = await geocode({ address: 'Πατησίων 100' });

        expect(suggestions).toMatchObject({ status: 'OVER_QUERY_LIMIT', predictions: [] });
        expect(details.status).toBe('OVER_QUERY_LIMIT');
        expect(point).toMatchObject({ status: 'OVER_QUERY_LIMIT', results: [] });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('leaves the outage alert for what Google says, not for our own budget', async () => {
        mockBudget.mockResolvedValue(spent);

        await placeAutocomplete({ input: 'Πατησίων', country: 'gr', language: 'el' });

        expect(mockAlert).not.toHaveBeenCalled();
    });
});

describe('geocode', () => {
    // A dead key stops the address box of the map and the signup's position
    // in silence, as it stops the address fields.
    it('alerts the team when Google denies the request', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: 'REQUEST_DENIED', error_message: 'The provided API key is expired.' }) });

        await geocode({ address: 'Πατησίων 100' });

        expect(mockAlert).toHaveBeenCalledTimes(1);
        expect(mockAlert.mock.calls[0][0].context).toEqual({ operation: 'geocoding', status: 'REQUEST_DENIED' });
    });

    it('does not alert for an address that Google does not know', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: 'ZERO_RESULTS', results: [] }) });

        await geocode({ address: 'Πατησίων 100' });

        expect(mockAlert).not.toHaveBeenCalled();
    });

    it('adds the key to the parameters of the caller', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: 'OK', results: [] }) });

        await geocode({ address: 'Πατησίων 100', region: 'gr', language: 'el' });

        const url = new URL(fetchMock.mock.calls[0][0] as string);
        expect(url.origin + url.pathname).toBe('https://maps.googleapis.com/maps/api/geocode/json');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            address: 'Πατησίων 100',
            region: 'gr',
            language: 'el',
            key: 'test-google-key',
        });
    });

    // A Google that does not answer must not hold the address box of the map.
    it('gives the request a deadline, as the Places requests have', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: 'OK', results: [] }) });

        await geocode({ address: 'Πατησίων 100' });

        expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    });
});
