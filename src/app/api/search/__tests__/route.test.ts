/** @jest-environment node */
jest.mock('@/lib/search/core', () => ({
    searchInRealm: jest.fn(),
}));
jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn() }));
// The admission has its own tests. Here it lets every search through as it came, unless a case says otherwise.
const mockAdmit = jest.fn();
jest.mock('@/lib/search/admission', () => ({ admitPublicSearch: (...args: unknown[]) => mockAdmit(...args) }));

import { NextRequest } from 'next/server';
import { POST } from '../route';
import { searchInRealm } from '@/lib/search/core';
import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/zod-schemas/search';

const mockSearch = searchInRealm as jest.MockedFunction<typeof searchInRealm>;
const API_ORIGIN = { surface: 'api', automated: false };

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/search', {
    method: 'POST',
    body: JSON.stringify(body),
}));

describe('POST /api/search', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockSearch.mockResolvedValue({ results: [], total: 0, dropped: 0, derivedFilters: {} });
        mockAdmit.mockImplementation(async (_surface, request) => ({ ok: true, request, options: { origin: API_ORIGIN } }));
    });

    it('passes the administrative body filters to the search', async () => {
        await post({ query: 'πάρκα', administrativeBodyIds: ['body1'], administrativeBodyTypes: ['committee'] });

        expect(mockSearch.mock.calls[0][0]).toMatchObject({
            administrativeBodyIds: ['body1'],
            administrativeBodyTypes: ['committee'],
        });
    });

    it('passes the kinds of authority to the search', async () => {
        await post({ query: 'πάρκα', authorityTypes: ['region'] });

        expect(mockSearch.mock.calls[0][0]).toMatchObject({ authorityTypes: ['region'] });
    });

    // Regression: the API's `location` once reached a search field of another
    // name, so the filter was validated and then ignored. The two now share
    // one name and one unit, and the route passes the filter through.
    it('passes the location to the search unchanged', async () => {
        await post({ query: 'πάρκα', location: { point: { lat: 38, lng: 23.7 }, radiusMeters: 2000 } });

        expect(mockSearch.mock.calls[0][0].location).toEqual({ point: { lat: 38, lng: 23.7 }, radiusMeters: 2000 });
    });

    it('applies the default radius of 5000 metres', async () => {
        await post({ query: 'πάρκα', location: { point: { lat: 38, lng: 23.7 } } });

        expect(mockSearch.mock.calls[0][0].location?.radiusMeters).toBe(5000);
    });

    it('sets no location when the request has none', async () => {
        await post({ query: 'πάρκα' });

        expect(mockSearch.mock.calls[0][0].location).toBeUndefined();
    });

    it('turns the paging fields into the search config and passes nothing else', async () => {
        await post({ query: 'πάρκα', page: 3, pageSize: 20, detailed: true });

        const request = mockSearch.mock.calls[0][0];
        expect(request.config).toMatchObject({ from: 40, size: 20, detailed: true });
        expect(request).not.toHaveProperty('page');
        expect(request).not.toHaveProperty('pageSize');
        expect(request).not.toHaveProperty('detailed');
    });

    it('reports the pagination of the page and the page size that the request asked for', async () => {
        mockSearch.mockResolvedValue({ results: [], total: 45, dropped: 0, derivedFilters: {} });

        const response = await post({ query: 'πάρκα', page: 2, pageSize: 20 });

        expect((await response.json()).pagination).toEqual({ total: 45, page: 2, pageSize: 20, totalPages: 3 });
    });

    // A point does not replace a period named in the text: "πάρκα το 2025" with
    // a point must still search 2025, so the extraction stays on.
    it('reads the query text for filters when the request has a location', async () => {
        await post({ query: 'πάρκα το 2025', location: { point: { lat: 37.98, lng: 23.73 }, radiusMeters: 5000 } });

        expect(mockSearch.mock.calls[0][0].config?.extractFilters).toBe(true);
    });

    // A caller that holds its filters, or that sends a title and not a
    // question, can decline the model call and the lookups.
    it('lets the request turn the reading of the query off', async () => {
        await post({ query: 'Ανάπλαση πλατείας Συντάγματος', extractFilters: false });

        expect(mockSearch.mock.calls[0][0].config?.extractFilters).toBe(false);
        expect(mockSearch.mock.calls[0][0]).not.toHaveProperty('extractFilters');
    });

    // The text goes to the index and to the embedding model.
    it('refuses a query longer than the longest search text, before it counts or searches', async () => {
        const response = await post({ query: 'α'.repeat(MAX_SEARCH_QUERY_LENGTH + 1) });

        expect(response.status).toBe(400);
        expect((await response.json()).error).toMatchObject({ code: 'INVALID_REQUEST', details: [{ path: ['query'] }] });
        expect(mockAdmit).not.toHaveBeenCalled();
        expect(mockSearch).not.toHaveBeenCalled();
    });

    it('searches a query of the longest length', async () => {
        const response = await post({ query: 'α'.repeat(MAX_SEARCH_QUERY_LENGTH) });

        expect(response.status).toBe(200);
        expect(mockSearch).toHaveBeenCalledTimes(1);
    });

    it('admits the search as the API, and searches with what the admission gives back', async () => {
        const admitted = { query: 'πάρκα', config: { extractFilters: false } };
        mockAdmit.mockResolvedValue({ ok: true, request: admitted, options: { origin: API_ORIGIN } });

        await post({ query: 'πάρκα' });

        expect(mockAdmit.mock.calls[0][0]).toBe('api');
        // The route passes the headers of its own request: the admission reads no request scope.
        expect(mockAdmit.mock.calls[0][2]).toBeInstanceOf(Headers);
        expect(mockSearch.mock.calls[0][0]).toBe(admitted);
        expect(mockSearch.mock.calls[0][2]).toEqual({ origin: API_ORIGIN });
    });

    it('answers a client past its cap with 429 and the wait, and does not search', async () => {
        mockAdmit.mockResolvedValue({ ok: false, retryAfterMs: 42_000 });

        const response = await post({ query: 'πάρκα' });

        expect(response.status).toBe(429);
        expect(response.headers.get('Retry-After')).toBe('42');
        expect((await response.json()).error.code).toBe('RATE_LIMITED');
        expect(mockSearch).not.toHaveBeenCalled();
    });
});
