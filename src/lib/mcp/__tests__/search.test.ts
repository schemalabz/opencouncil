/** @jest-environment node */
jest.mock('@/lib/search/core', () => ({ searchInRealm: jest.fn() }));
jest.mock('../realmGuards', () => ({
    assertCitiesInRealm: jest.fn(),
    requireCityBodies: jest.fn(),
    requireRealmBodies: jest.fn(),
    requireRealmCity: jest.fn(),
}));
jest.mock('../realm-context', () => ({
    currentRealm: () => 'greece',
    currentBaseUrl: () => 'https://opencouncil.gr',
}));
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: {} }));
const mockBudget = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: (...args: unknown[]) => mockBudget(...args) }));
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('next-intl/server', () => ({ getTranslations: jest.fn() }));

import { searchInRealm } from '@/lib/search/core';
import { requireRealmBodies } from '../realmGuards';
import { mcpSearch } from '../data';

const searchInRealmMock = searchInRealm as jest.Mock;
const ANONYMOUS = null;

beforeEach(() => {
    jest.clearAllMocks();
    searchInRealmMock.mockResolvedValue({ results: [], total: 0, dropped: 0, derivedFilters: {} });
    mockBudget.mockResolvedValue({ ok: true });
});

describe('mcpSearch body filters', () => {
    it('checks the body ids and searches by both body filters', async () => {
        await mcpSearch({
            query: 'πάρκα',
            administrativeBodyIds: ['b1'],
            administrativeBodyTypes: ['committee'],
            page: 1,
            pageSize: 10,
        }, ANONYMOUS);

        expect(requireRealmBodies).toHaveBeenCalledWith(['b1'], undefined);
        expect(searchInRealmMock.mock.calls[0][0]).toMatchObject({
            administrativeBodyIds: ['b1'],
            administrativeBodyTypes: ['committee'],
        });
    });

    it('passes the kinds of authority to the search', async () => {
        await mcpSearch({ query: 'πάρκα', authorityTypes: ['region'], page: 1, pageSize: 10 }, ANONYMOUS);

        expect(searchInRealmMock.mock.calls[0][0]).toMatchObject({ authorityTypes: ['region'] });
    });

    it('says so when the kind filter leaves no subject', async () => {
        searchInRealmMock.mockResolvedValue({ results: [], total: 0, dropped: 0, derivedFilters: {} });

        const result = await mcpSearch({ query: 'πάρκα', authorityTypes: ['region'], page: 1, pageSize: 10 }, ANONYMOUS);

        expect(result.note).toMatch(/authorityTypes filter is on and no subject matches/);
    });

    it.each([
        ['the kind filter has results', { authorityTypes: ['region' as const] }, 3],
        ['an empty page has no kind filter', {}, 0],
    ])('adds no note about the kind filter when %s', async (_case, filter, total) => {
        searchInRealmMock.mockResolvedValue({ results: [], total, dropped: 0, derivedFilters: {} });

        const result = await mcpSearch({ query: 'πάρκα', ...filter, page: 1, pageSize: 10 }, ANONYMOUS);

        expect(result).not.toHaveProperty('note');
    });

    it('checks no body ids when none are given', async () => {
        await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(requireRealmBodies).not.toHaveBeenCalled();
    });

    // An unknown id must stop the search, not answer an empty page.
    it('does not search when a body id is unknown', async () => {
        (requireRealmBodies as jest.Mock).mockRejectedValueOnce(new Error('Unknown administrative body: x. See get_city.'));

        await expect(mcpSearch({ query: 'πάρκα', administrativeBodyIds: ['x'], page: 1, pageSize: 10 }, ANONYMOUS))
            .rejects.toThrow('Unknown administrative body');
        expect(searchInRealmMock).not.toHaveBeenCalled();
    });

    it('checks the body ids against the municipalities the caller names', async () => {
        await mcpSearch({ query: 'πάρκα', cityIds: ['athens'], administrativeBodyIds: ['b1'], page: 1, pageSize: 10 }, ANONYMOUS);

        expect(requireRealmBodies).toHaveBeenCalledWith(['b1'], ['athens']);
    });
});


describe('mcpSearch open date range', () => {
    // MCP ends a range without an end at today's date, which Elasticsearch
    // reads as the end of that day; the map ends at the current moment.
    beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-10-05T14:03:12Z')));
    afterEach(() => jest.useRealTimers());

    it('ends a range with only a start at the end of today', async () => {
        await mcpSearch({ query: 'πάρκα', dateFrom: '2026-01-01', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(searchInRealmMock.mock.calls[0][0].dateRange).toEqual({ start: '2026-01-01', end: '2026-10-05' });
    });
});

describe('mcpSearch pagination', () => {
    it('reports the pagination in the shared shape', async () => {
        searchInRealmMock.mockResolvedValue({ results: [], total: 25, dropped: 0, derivedFilters: {} });
        const result = await mcpSearch({ query: 'πάρκα', page: 2, pageSize: 10 }, ANONYMOUS);
        expect(result.pagination).toEqual({ total: 25, page: 2, pageSize: 10, totalPages: 3 });
        expect(result).not.toHaveProperty('note');
    });

    it('counts the pages by the page size asked for', async () => {
        searchInRealmMock.mockResolvedValue({ results: [], total: 25, dropped: 0, derivedFilters: {} });
        const result = await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 5 }, ANONYMOUS);
        expect(result.pagination).toEqual({ total: 25, page: 1, pageSize: 5, totalPages: 5 });
    });

    // A total that may count withheld hits would tell the caller that they exist.
    it('leaves the total and the page count out when results were withheld', async () => {
        searchInRealmMock.mockResolvedValue({ results: [], total: 25, dropped: 1, derivedFilters: {} });
        const result = await mcpSearch({ query: 'πάρκα', page: 2, pageSize: 10 }, ANONYMOUS);
        expect(result.pagination).toEqual({ page: 2, pageSize: 10 });
        expect(result).toHaveProperty('note');
    });
});

// A semantic search embeds its query with a hosted model, and the tool needs no token.
describe('mcpSearch semantic budget', () => {
    const spent = { ok: false, cap: { name: 'all', key: 'k', max: 1, windowMs: 1 }, retryAfterMs: 1000 };
    const config = () => searchInRealmMock.mock.calls[0][0].config;

    it('counts the semantic search of a caller without a token', async () => {
        await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(mockBudget).toHaveBeenCalledWith('mcp-anonymous-semantic');
        expect(config().enableSemanticSearch).toBe(true);
    });

    it('answers on the words alone once the budget is spent, and says so', async () => {
        mockBudget.mockResolvedValue(spent);

        const result = await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(searchInRealmMock).toHaveBeenCalledTimes(1);
        expect(config().enableSemanticSearch).toBe(false);
        expect(result.note).toMatch(/words of the query only/);
    });

    it('adds no note while the budget is open', async () => {
        const result = await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(result).not.toHaveProperty('note');
    });

    it('keeps both notes when results were withheld and the budget is spent', async () => {
        mockBudget.mockResolvedValue(spent);
        searchInRealmMock.mockResolvedValue({ results: [], total: 25, dropped: 1, derivedFilters: {} });

        const result = await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(result.note).toMatch(/total count is unknown/);
        expect(result.note).toMatch(/words of the query only/);
    });

    it('does not count a caller with a token', async () => {
        mockBudget.mockResolvedValue(spent);

        await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, { userId: 'u1' } as never);

        expect(mockBudget).not.toHaveBeenCalled();
        expect(config().enableSemanticSearch).toBe(true);
    });

    it('does not count a listing by filters, which embeds nothing', async () => {
        await mcpSearch({ cityIds: ['athens'], page: 1, pageSize: 10 }, ANONYMOUS);

        expect(mockBudget).not.toHaveBeenCalled();
    });

    // The claim and the search must read the same query: a text of spaces is
    // a listing for the search, so it must be one for the budget too.
    it('treats a query of spaces as a listing by filters', async () => {
        mockBudget.mockResolvedValue(spent);

        const result = await mcpSearch({ query: '   ', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(mockBudget).not.toHaveBeenCalled();
        expect(result).not.toHaveProperty('note');
        expect(searchInRealmMock.mock.calls[0][0].query).toBeUndefined();
    });

    it('says in the log that the search came through the MCP server', async () => {
        await mcpSearch({ query: 'πάρκα', page: 1, pageSize: 10 }, ANONYMOUS);

        expect(searchInRealmMock.mock.calls[0][2]).toEqual({ origin: { surface: 'mcp', automated: false } });
    });
});
