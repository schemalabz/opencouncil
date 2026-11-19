import { format } from 'node:util';
import type { Result } from '@/lib/result';

jest.mock('@/lib/discord-core', () => ({
    sendErrorAdminAlert: jest.fn().mockResolvedValue(undefined),
}));
// The budgets and the client caps have their own tests; here every call is inside them unless a case says otherwise.
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: async () => ({ ok: true }) }));
const mockAdmitClient = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ admitClient: (...args: unknown[]) => mockAdmitClient(...args) }));

const mockFetch = jest.fn();
global.fetch = mockFetch;

// actions.ts reads env at import time, so each case loads a fresh copy with the
// env it needs. The discord mock factory re-runs per isolated registry, which
// gives a clean spy too. Mirrors src/lib/search/__tests__/hits.test.ts.
const load = (deploymentEnv: string) => {
    let actions!: typeof import('../actions');
    let discord!: { sendErrorAdminAlert: jest.Mock };
    jest.isolateModules(() => {
        jest.doMock('@/env.mjs', () => ({
            env: { GOOGLE_API_KEY: 'test-google-key', DEPLOYMENT_ENV: deploymentEnv },
        }));
        discord = require('@/lib/discord-core');
        actions = require('../actions');
    });
    return { ...actions, alert: discord.sendErrorAdminAlert };
};

const googleReplies = (data: unknown) => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => data });
};

describe('Google Places outage alerting', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockAdmitClient.mockResolvedValue(true);
        jest.spyOn(console, 'error').mockImplementation(() => { });
        jest.spyOn(console, 'warn').mockImplementation(() => { });
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('alerts the team when the API key is denied', async () => {
        const { getPlaceSuggestions, alert } = load('production');
        googleReplies({ status: 'REQUEST_DENIED', error_message: 'The provided API key is expired.' });

        await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(alert).toHaveBeenCalledTimes(1);
        const [payload] = alert.mock.calls[0];
        expect(payload.source).toBe('Google Places');
        expect(payload.error).toContain('REQUEST_DENIED');
        expect(payload.error).toContain('The provided API key is expired.');
        expect(payload.context).toEqual({ operation: 'suggestions', status: 'REQUEST_DENIED' });
    });

    it('alerts when the quota is exhausted', async () => {
        const { getPlaceSuggestions, alert } = load('production');
        googleReplies({ status: 'OVER_QUERY_LIMIT' });

        await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert.mock.calls[0][0].context).toMatchObject({ status: 'OVER_QUERY_LIMIT' });
    });

    it('alerts for a denied place details lookup', async () => {
        const { getPlaceDetails, alert } = load('production');
        googleReplies({ status: 'REQUEST_DENIED' });

        await getPlaceDetails({ placeId: 'abc' });

        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert.mock.calls[0][0].context).toEqual({ operation: 'details', status: 'REQUEST_DENIED' });
    });

    // While Google refuses, every lookup fails the same way: each pause in a
    // reader's typing, and each municipality of a search that names a place.
    it('alerts once for a run of failed lookups, not once for each', async () => {
        const { getPlaceSuggestions, alert } = load('production');
        googleReplies({ status: 'REQUEST_DENIED' });

        await getPlaceSuggestions({ input: 'Πατ' });
        await getPlaceSuggestions({ input: 'Πατησ' });
        await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(alert).toHaveBeenCalledTimes(1);
    });

    it('alerts for each kind of failure on its own', async () => {
        const { getPlaceSuggestions, getPlaceDetails, alert } = load('production');

        googleReplies({ status: 'REQUEST_DENIED' });
        await getPlaceSuggestions({ input: 'Πατησίων 100' });
        await getPlaceDetails({ placeId: 'abc' });
        googleReplies({ status: 'OVER_QUERY_LIMIT' });
        await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(alert.mock.calls.map(([payload]) => payload.context)).toEqual([
            { operation: 'suggestions', status: 'REQUEST_DENIED' },
            { operation: 'details', status: 'REQUEST_DENIED' },
            { operation: 'suggestions', status: 'OVER_QUERY_LIMIT' },
        ]);
    });

    it.each(['ZERO_RESULTS', 'NOT_FOUND', 'INVALID_REQUEST'])(
        'does not alert for %s',
        async (status) => {
            const { getPlaceSuggestions, alert } = load('production');
            googleReplies({ status, predictions: [] });

            await getPlaceSuggestions({ input: 'Πατησίων 100' });

            expect(alert).not.toHaveBeenCalled();
        }
    );

    it('does not alert on a successful lookup', async () => {
        const { getPlaceSuggestions, alert } = load('production');
        googleReplies({ status: 'OK', predictions: [{ place_id: 'abc', description: 'Πατησίων 100' }] });

        await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(alert).not.toHaveBeenCalled();
    });

    it('logs instead of alerting outside production', async () => {
        const { getPlaceSuggestions, alert } = load('preview');
        googleReplies({ status: 'REQUEST_DENIED' });

        await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(alert).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('REQUEST_DENIED'));
    });
});

describe('Google Places status pass-through', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockAdmitClient.mockResolvedValue(true);
        jest.spyOn(console, 'error').mockImplementation(() => { });
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('returns the Google status instead of collapsing it into an error', async () => {
        const { getPlaceSuggestions } = load('production');
        googleReplies({ status: 'REQUEST_DENIED', error_message: 'The provided API key is expired.' });

        // LocationSelector picks its message from this status, so the caller
        // must be able to read it. A failed Result would hide it in prose.
        const result = await getPlaceSuggestions({ input: 'Πατησίων 100' }) as Result<{ status: string }>;

        expect(result.success).toBe(true);
        expect(result.data?.status).toBe('REQUEST_DENIED');
    });

    it('still fails the Result when the request throws', async () => {
        const { getPlaceSuggestions } = load('production');
        mockFetch.mockRejectedValue(new TypeError('fetch failed'));

        const result = await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(result.success).toBe(false);
    });

    it('fails the Result on an HTTP error, and logs neither the key nor the input', async () => {
        const { getPlaceSuggestions } = load('production');
        mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });

        const result = await getPlaceSuggestions({ input: 'Πατησίων 100' });

        expect(result.success).toBe(false);
        const logged = (console.error as jest.Mock).mock.calls.map((args: unknown[]) => format(...args)).join('\n');
        expect(logged).toContain('Google Places autocomplete answered HTTP 500');
        expect(logged).not.toContain('test-google-key');
        expect(logged).not.toContain('Πατησίων');
    });
});

describe('Address lookups as public endpoints', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockAdmitClient.mockResolvedValue(true);
        jest.spyOn(console, 'error').mockImplementation(() => { });
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('answers a client past its cap with the spent-quota status and asks Google nothing', async () => {
        const { getPlaceSuggestions, getPlaceDetails, alert } = load('production');
        mockAdmitClient.mockResolvedValue(false);

        const suggestions = await getPlaceSuggestions({ input: 'Πατησίων 100' }) as Result<{ status: string }>;
        const details = await getPlaceDetails({ placeId: 'abc' }) as Result<{ status: string }>;

        // The address fields word OVER_QUERY_LIMIT already, so a refusal needs no new message.
        expect(suggestions.data?.status).toBe('OVER_QUERY_LIMIT');
        expect(details.data?.status).toBe('OVER_QUERY_LIMIT');
        expect(mockFetch).not.toHaveBeenCalled();
        // The limiter reports its own refusals; the outage alert is for Google's.
        expect(alert).not.toHaveBeenCalled();
    });

    it('counts suggestions and details on their own surfaces', async () => {
        const { getPlaceSuggestions, getPlaceDetails } = load('production');
        googleReplies({ status: 'ZERO_RESULTS' });

        await getPlaceSuggestions({ input: 'Πατησίων 100' });
        await getPlaceDetails({ placeId: 'abc' });

        expect(mockAdmitClient.mock.calls).toEqual([['places-autocomplete'], ['places-details']]);
    });

    it.each([
        ['a text longer than an address', { input: 'α'.repeat(201) }],
        ['a location that is not a point', { input: 'Πατησίων', location: '37.9;23.7&key=x' }],
        ['a country that is not a code', { input: 'Πατησίων', country: 'gr|country:us' }],
        ['a language that is not a tag', { input: 'Πατησίων', language: 'el&key=x' }],
    ])('refuses %s before it counts or asks', async (_what, data) => {
        const { getPlaceSuggestions } = load('production');

        const result = await getPlaceSuggestions(data);

        expect(result.success).toBe(false);
        expect(mockAdmitClient).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('keeps the bias towards a point and the realm restriction that the field sends', async () => {
        const { getPlaceSuggestions } = load('production');
        googleReplies({ status: 'OK', predictions: [] });

        await getPlaceSuggestions({ input: ' Rue de Rivoli ', location: '48.8566,2.3522', country: 'fr', language: 'fr' });

        const sent = Object.fromEntries(new URL(mockFetch.mock.calls[0][0] as string).searchParams);
        expect(sent).toMatchObject({
            input: 'Rue de Rivoli',
            location: '48.8566,2.3522',
            radius: '40000',
            components: 'country:fr',
            language: 'fr',
        });
    });
});
