/** @jest-environment node */
jest.mock('../core', () => ({ searchInRealm: jest.fn() }));
jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn() }));
jest.mock('next/headers', () => ({ headers: async () => new Headers() }));
// The admission has its own tests. Here it lets every search through as it came, unless a case says otherwise.
const mockAdmit = jest.fn();
jest.mock('../admission', () => ({ admitPublicSearch: (...args: unknown[]) => mockAdmit(...args) }));

import { searchInRealm } from '../core';
import { search } from '../index';

const searchInRealmMock = searchInRealm as jest.Mock;
const PAGE_ORIGIN = { surface: 'page', automated: false };

beforeEach(() => {
    jest.clearAllMocks();
    searchInRealmMock.mockResolvedValue({ results: [], total: 0, dropped: 0, derivedFilters: {} });
    mockAdmit.mockImplementation(async (_surface, request, _headers, options) => ({ ok: true, request, options: { ...options, origin: PAGE_ORIGIN } }));
});

// search() is a Server Action, so a browser can call it with any body. A bad
// point reached the Elasticsearch geo query, which rejected it: a 500 and a
// search failure alert. A throw alerts the team too, so the answer is a value.
const NOTHING = { results: [], total: 0, dropped: 0, derivedFilters: {} };

describe('search() Server Action location', () => {
    it.each([
        { point: { lat: 37.9 }, radiusMeters: 1000 },
        { point: { lat: 37.9, lng: 23.7 }, radiusMeters: -1 },
        { point: { lat: 200, lng: 23.7 }, radiusMeters: 1000 },
    ])('rejects the location %o before it reaches the search', async (location) => {
        await expect(search({ query: 'πάρκα', location } as never)).resolves.toEqual(NOTHING);
        expect(searchInRealmMock).not.toHaveBeenCalled();
    });

    it('passes a valid location to the search', async () => {
        const location = { point: { lat: 37.98, lng: 23.73 }, radiusMeters: 2000 };
        await search({ query: 'πάρκα', location });

        expect(searchInRealmMock.mock.calls[0][0].location).toEqual(location);
    });

    it('searches without a location when none is given', async () => {
        await search({ query: 'πάρκα' });

        expect(searchInRealmMock.mock.calls[0][0].location).toBeUndefined();
    });
});

// The id becomes the primary key of a SearchQuery row, and a browser can send anything.
describe('search() Server Action search id', () => {
    it('passes a UUID on to the search', async () => {
        const id = '7d0c7e4e-2b1a-4c55-9f3e-0a4b8a1c2d3e';

        await search({ query: 'πλατεία' }, { searchId: id });

        expect(mockAdmit.mock.calls[0][3]).toEqual({ skipQueryLog: false, searchId: id });
        expect(searchInRealmMock.mock.calls[0][2]).toMatchObject({ searchId: id });
    });

    it('rejects any other value before the search runs', async () => {
        await expect(search({ query: 'πλατεία' }, { searchId: "x'; DROP TABLE" })).resolves.toEqual(NOTHING);

        expect(mockAdmit).not.toHaveBeenCalled();
        expect(searchInRealmMock).not.toHaveBeenCalled();
    });
});

// search() needs no session, and a browser can send it any request.
describe('search() Server Action as a public search', () => {
    it('admits the search as the page, and searches with what the admission gives back', async () => {
        const admitted = { query: 'πάρκα', config: { extractFilters: false } };
        mockAdmit.mockResolvedValue({ ok: true, request: admitted, options: { origin: PAGE_ORIGIN, skipQueryLog: true } });

        await search({ query: 'πάρκα' });

        expect(mockAdmit.mock.calls[0][0]).toBe('page');
        expect(searchInRealmMock.mock.calls[0][0]).toBe(admitted);
        expect(searchInRealmMock.mock.calls[0][2]).toEqual({ origin: PAGE_ORIGIN, skipQueryLog: true });
    });

    // A throw from a Server Action alerts the team.
    it('answers a client past its cap with an empty, marked response, and does not search or throw', async () => {
        mockAdmit.mockResolvedValue({ ok: false, retryAfterMs: 30_000 });

        const response = await search({ query: 'πάρκα' });

        expect(response).toEqual({ results: [], total: 0, dropped: 0, derivedFilters: {}, limited: { retryAfterMs: 30_000 } });
        expect(searchInRealmMock).not.toHaveBeenCalled();
    });

    it.each([
        [undefined, 10],
        [15, 15],
        [100_000, 100],
        [-5, 1],
        ['40' as never, 40],
        [{} as never, 10],
        [{ toString: 'x' } as never, 10],
    ])('bounds the page size the browser sends: %p searches for %p', async (size, expected) => {
        await search({ query: 'πάρκα', config: { size } });

        expect(mockAdmit.mock.calls[0][1].config.size).toBe(expected);
    });

    it.each([
        [{ config: { from: 1e9 } }],
        [{ config: { from: -1 } }],
        [{ config: 'x' }],
        [{ cityIds: 'athens' }],
        [{ topicIds: [{}] }],
        [{ tier: 'x' }],
        [{ administrativeBodyTypes: ['x'] }],
        [{ dateRange: { start: 'x', end: '2026-01-01' } }],
    ])('answers the malformed request %j with nothing, before it counts or searches', async (fields) => {
        await expect(search({ query: 'πάρκα', ...fields } as never)).resolves.toEqual(NOTHING);
        expect(mockAdmit).not.toHaveBeenCalled();
        expect(searchInRealmMock).not.toHaveBeenCalled();
    });

    it('searches up to the last result that Elasticsearch serves, and not past it', async () => {
        await search({ query: 'πάρκα', config: { size: 15, from: 9985 } });
        expect(mockAdmit.mock.calls[0][1].config).toEqual({ size: 15, from: 9985 });

        mockAdmit.mockClear();
        await expect(search({ query: 'πάρκα', config: { size: 15, from: 9986 } })).resolves.toEqual(NOTHING);
        expect(mockAdmit).not.toHaveBeenCalled();
    });

    it('logs the fields of a refused request, and no value that a reader typed', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        await search({ query: 'canary', cityIds: ['canary', 7], tier: 'canary' } as never, { searchId: 'canary' });
        expect(warn.mock.calls).toEqual([['[search] Refused a malformed request:', 'cityIds.1, tier, searchId']]);
        warn.mockRestore();
    });

    it.each([[null], [undefined], ['x']])('answers %p in place of a request with nothing', async (request) => {
        await expect(search(request as never)).resolves.toEqual(NOTHING);
    });

    it('passes on every field that the search page sends', async () => {
        const request = {
            query: 'πάρκα',
            cityIds: ['athens'],
            personIds: ['person1'],
            partyIds: ['p1'],
            administrativeBodyIds: ['b1'],
            administrativeBodyTypes: ['council' as const],
            tier: 'all' as const,
            topicIds: ['t1'],
            dateRange: { start: '2026-01-01', end: '2026-01-31' },
            config: { enableSemanticSearch: true, extractFilters: false, enableHighlights: true, size: 15, from: 30, detailed: false },
        };
        await search(request);

        expect(mockAdmit.mock.calls[0][1]).toEqual(request);
    });

    it('keeps the query log choice of the page, and reads no other option from the browser', async () => {
        await search({ query: 'πάρκα' }, { skipQueryLog: true, origin: { surface: 'mcp', automated: false } } as never);

        expect(mockAdmit.mock.calls[0][3]).toEqual({ skipQueryLog: true, searchId: undefined });
    });
});
