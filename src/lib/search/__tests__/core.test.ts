// core.ts wires the model, Elasticsearch and Postgres together. These cases
// mock all three boundaries and assert the request that reaches
// buildSearchQuery: which filters the search ran with, and whether the model
// was consulted at all.
jest.mock('@/env.mjs', () => ({ env: { ELASTICSEARCH_URL: 'http://es.test', ELASTICSEARCH_API_KEY: 'k', ELASTICSEARCH_INDEX: 'subjects-test' } }));
jest.mock('@/lib/ai', () => ({ aiChat: jest.fn() }));
jest.mock('@elastic/elasticsearch', () => ({ Client: jest.fn().mockImplementation(() => ({ search: jest.fn(), indices: { getMapping: jest.fn() } })) }));
jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: { subject: { findMany: jest.fn().mockResolvedValue([]) }, speakerSegment: { findMany: jest.fn().mockResolvedValue([]) }, $queryRaw: jest.fn().mockResolvedValue([]) },
}));
jest.mock('@/lib/discord-core', () => ({ sendErrorAdminAlert: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/db/searchQueries', () => ({ logSearchQuery: jest.fn() }));
// A memo per key, so a second call with the same key is a cache hit: the
// cases below assert what is keyed and tagged, and what still runs on a hit.
const cacheEntries = new Map<string, Promise<unknown>>();
jest.mock('@/lib/cache/index', () => ({
    createCache: jest.fn((fn: () => Promise<unknown>, keyParts: string[]) => () => {
        const key = keyParts.join(':');
        if (!cacheEntries.has(key)) cacheEntries.set(key, fn());
        return cacheEntries.get(key);
    }),
}));
jest.mock('@/lib/db/cities', () => ({
    getCities: jest.fn(),
    getListedCitiesCached: jest.fn(),
}));
jest.mock('@/lib/db/cityAuthority', () => ({ getCityAuthoritiesInRealm: jest.fn() }));
jest.mock('@/lib/db/cityTimezone', () => ({ getCityTimezone: jest.fn() }));
jest.mock('@/lib/db/administrativeBodies', () => ({ getSecondaryBodyIdsCached: jest.fn() }));
jest.mock('../filters', () => ({
    ...jest.requireActual('../filters'),
    extractFilters: jest.fn(),
    processFilters: jest.fn(),
}));
jest.mock('../retry', () => ({
    executeElasticsearchWithRetry: jest.fn((run: () => unknown) => run()),
}));
jest.mock('../query', () => ({ buildSearchQuery: jest.fn(() => ({ query: { match_all: {} } })) }));
jest.mock('../related', () => ({
    ...jest.requireActual<typeof import('../related')>('../related'),
    buildRelatedSubjectsQuery: jest.fn(() => ({ query: { match_all: {} } })),
}));

import { format } from 'node:util';
import { Client } from '@elastic/elasticsearch';
import { resetIndexProfileCache } from '../profile';
import prisma from '@/lib/db/prisma';
import { getCities, getListedCitiesCached } from '@/lib/db/cities';
import { getCityAuthoritiesInRealm } from '@/lib/db/cityAuthority';
import { sendErrorAdminAlert } from '@/lib/discord-core';
import { logSearchQuery } from '@/lib/db/searchQueries';
import { extractFilters, processFilters, NO_EXTRACTED_FILTERS, SearchBudgetSpentError } from '../filters';
import { buildSearchQuery } from '../query';
import { buildRelatedSubjectsQuery } from '../related';
import { createCache } from '@/lib/cache/index';
import { getCityTimezone } from '@/lib/db/cityTimezone';
import { getSecondaryBodyIdsCached } from '@/lib/db/administrativeBodies';
import { searchInRealm, searchSubjectsInRealm, searchRelatedSubjectsInRealm } from '../core';
import type { SearchRequest } from '../types';

const extractFiltersMock = extractFilters as jest.MockedFunction<typeof extractFilters>;
const processFiltersMock = processFilters as jest.MockedFunction<typeof processFilters>;
const buildSearchQueryMock = buildSearchQuery as jest.MockedFunction<typeof buildSearchQuery>;
const buildRelatedSubjectsQueryMock = buildRelatedSubjectsQuery as jest.MockedFunction<typeof buildRelatedSubjectsQuery>;
const createCacheMock = createCache as jest.MockedFunction<typeof createCache>;
const getCitiesMock = getCities as jest.MockedFunction<typeof getCities>;
const getListedCitiesCachedMock = getListedCitiesCached as jest.MockedFunction<typeof getListedCitiesCached>;
const sendErrorAdminAlertMock = sendErrorAdminAlert as jest.MockedFunction<typeof sendErrorAdminAlert>;
const logSearchQueryMock = logSearchQuery as jest.MockedFunction<typeof logSearchQuery>;
const getCityAuthoritiesInRealmMock = getCityAuthoritiesInRealm as jest.MockedFunction<typeof getCityAuthoritiesInRealm>;

const REALM_CITIES = ['athens', 'chania', 'argos'];
/** The cities of the realm as the database gives them: each with its kind of authority. */
const REALM_CITY_ROWS = REALM_CITIES.map(id => ({ id, authorityType: 'municipality' as const }));
const SECONDARY_IDS = ['youth-athens'];
const getSecondaryBodyIdsCachedMock = getSecondaryBodyIdsCached as jest.MockedFunction<typeof getSecondaryBodyIdsCached>;

const findManyMock = prisma.subject.findMany as jest.Mock;

// The Elasticsearch client is constructed once at module scope, so the search
// mock has to be read off that instance rather than re-mocked per test.
const esSearchMock = (Client as unknown as jest.Mock).mock.results[0].value.search as jest.Mock;
const esGetMappingMock = (Client as unknown as jest.Mock).mock.results[0].value.indices.getMapping as jest.Mock;

/** The mapping the alias resolves to: one concrete index whose semantic fields name an endpoint. */
const mappingOf = (index: string, inferenceId: string) => ({
    [index]: { mappings: { properties: { name: { type: 'text', fields: { semantic: { type: 'semantic_text', inference_id: inferenceId } } } } } },
});

/** The SearchRequest that reached the query builder — what the search actually ran. */
const requestSentToElasticsearch = (): SearchRequest => buildSearchQueryMock.mock.calls[0][0];

beforeEach(() => {
    jest.clearAllMocks();
    cacheEntries.clear();
    resetIndexProfileCache();
    esGetMappingMock.mockResolvedValue(mappingOf('subjects-test', '.jina-embeddings-v5-text-small'));
    esSearchMock.mockResolvedValue({ hits: { total: { value: 0, relation: 'eq' }, hits: [] }, took: 1 });
    getCitiesMock.mockResolvedValue(REALM_CITY_ROWS as never);
    getListedCitiesCachedMock.mockResolvedValue(REALM_CITY_ROWS as never);
    getSecondaryBodyIdsCachedMock.mockResolvedValue(SECONDARY_IDS);
    // Every candidate id is inside the realm unless a case says otherwise.
    getCityAuthoritiesInRealmMock.mockImplementation(async (ids: string[]) => REALM_CITY_ROWS.filter(city => ids.includes(city.id)));
    findManyMock.mockResolvedValue([]);
    extractFiltersMock.mockResolvedValue(NO_EXTRACTED_FILTERS);
    processFiltersMock.mockResolvedValue({ cityIds: undefined, dateRange: undefined, locations: undefined });
});

describe('searchInRealm — deriving filters from the query text', () => {
    it('consults the model by default', async () => {
        await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(extractFiltersMock).toHaveBeenCalledWith('ανακύκλωση', 'greece', undefined);
        expect(processFiltersMock).toHaveBeenCalled();
    });

    // processFilters keeps a region out of the place lookups, so it needs
    // the kind of each city that the search covers, not the id alone.
    it('hands the processing the cities with their kind of authority', async () => {
        const rows = [{ id: 'athens', authorityType: 'municipality' as const }, { id: 'attica', authorityType: 'region' as const }];
        getCitiesMock.mockResolvedValue(rows.map(row => ({ ...row, name: row.id })) as never);

        await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(processFiltersMock).toHaveBeenCalledWith(NO_EXTRACTED_FILTERS, 'greece', rows);
    });

    // The cap of the client is claimed where the reading is paid, on a cache
    // miss inside extractFilters, so the search hands the claim on.
    it('hands the reading the claim on the cap of the client', async () => {
        const claimReading = jest.fn();

        await searchInRealm({ query: 'ανακύκλωση' }, 'greece', { claimReading });

        expect(extractFiltersMock).toHaveBeenCalledWith('ανακύκλωση', 'greece', claimReading);
    });

    // The derivation costs a model call plus a geocode per candidate city. A
    // caller whose UI already holds the filters must be able to pay for neither.
    it('consults nothing when the caller turns extraction off', async () => {
        await searchInRealm({ query: 'ανακύκλωση', config: { extractFilters: false } }, 'greece');

        expect(extractFiltersMock).not.toHaveBeenCalled();
        expect(processFiltersMock).not.toHaveBeenCalled();
        expect(esSearchMock).toHaveBeenCalled();
    });

    it('consults nothing for a filter-only search, which has no text to read', async () => {
        await searchInRealm({ cityIds: ['athens'] }, 'greece');

        expect(extractFiltersMock).not.toHaveBeenCalled();
    });
});

describe('searchInRealm — what a search leaves in the log', () => {
    // A search page, the map and the API reach one function. The request
    // record names the path; this line names the entry point as the search
    // saw it, next to the id of the search.
    it('names the entry point of the search, and whether a program sent it', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => { });
        const origin = { surface: 'page' as const, automated: true };

        await searchInRealm({ query: 'ανακύκλωση' }, 'greece', { origin });

        const started = log.mock.calls.find(([message]) => String(message).includes('Search Session Started'));
        expect(started?.[1]).toMatchObject({ origin });
        log.mockRestore();
    });

    it('goes on when the budget of the reading is spent, without an error in the log', async () => {
        extractFiltersMock.mockRejectedValue(new SearchBudgetSpentError('search-extraction'));
        const errors = jest.spyOn(console, 'error').mockImplementation(() => { });
        const warnings = jest.spyOn(console, 'warn').mockImplementation(() => { });

        await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(esSearchMock).toHaveBeenCalled();
        expect(errors).not.toHaveBeenCalled();
        expect(warnings).toHaveBeenCalledWith(expect.stringContaining('search-extraction'));
        errors.mockRestore();
        warnings.mockRestore();
    });
});

describe('searchInRealm — extraction is advisory', () => {
    it('fills a city the caller left unset', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: undefined, locations: undefined });

        await searchInRealm({ query: 'ανακύκλωση στα Χανιά' }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['chania']);
    });

    // The caller's filters are the ones the UI shows. Letting the model's
    // reading of the query win would search a municipality that contradicts the
    // pills on screen.
    it('never replaces a city the caller set', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: undefined, locations: undefined });

        await searchInRealm({ query: 'πάρκα Χανίων', cityIds: ['athens'] }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['athens']);
    });

    it('never replaces a date range the caller set', async () => {
        const callerRange = { start: '2026-01-01T00:00:00.000Z', end: '2026-01-31T23:59:59.999Z' };
        processFiltersMock.mockResolvedValue({
            cityIds: undefined,
            dateRange: { start: '2025-01-01T00:00:00.000Z', end: '2025-12-31T23:59:59.999Z' },
            locations: undefined,
        });

        await searchInRealm({ query: 'προϋπολογισμός πέρσι', dateRange: callerRange }, 'greece');

        expect(requestSentToElasticsearch().dateRange).toEqual(callerRange);
    });

    it('fills a date range the caller left unset', async () => {
        const derived = { start: '2025-01-01T00:00:00.000Z', end: '2025-12-31T23:59:59.999Z' };
        processFiltersMock.mockResolvedValue({ cityIds: undefined, dateRange: derived, locations: undefined });

        await searchInRealm({ query: 'προϋπολογισμός πέρσι' }, 'greece');

        expect(requestSentToElasticsearch().dateRange).toEqual(derived);
    });

    // The map's quick-range pill is a default window, not a period the reader
    // typed: it applies when nothing else names one, and a period in the text
    // still wins over it (and is reported back, so the pill moves to match).
    it('searches the fallback window when neither the caller nor the text names a period', async () => {
        const fallback = { start: '2026-09-21T14:03:12.000Z', end: '2026-10-05T14:03:12.000Z' };

        await searchInRealm({ query: 'παιδικοί σταθμοί', fallbackDateRange: fallback }, 'greece');

        expect(requestSentToElasticsearch().dateRange).toEqual(fallback);
    });

    it('lets a period read from the text replace the fallback window', async () => {
        const fallback = { start: '2026-09-21T14:03:12.000Z', end: '2026-10-05T14:03:12.000Z' };
        const derived = { start: '2026-02-01T00:00:00.000Z', end: '2026-02-28T23:59:59.999Z' };
        processFiltersMock.mockResolvedValue({ cityIds: undefined, dateRange: derived, locations: undefined });

        const response = await searchInRealm({ query: 'παιδικοί σταθμοί τον Φεβρουάριο', fallbackDateRange: fallback }, 'greece');

        expect(requestSentToElasticsearch().dateRange).toEqual(derived);
        expect(response.derivedFilters).toEqual({ dateRange: derived });
    });

    it('lets a date range the caller set replace the fallback window', async () => {
        const fallback = { start: '2026-09-21T14:03:12.000Z', end: '2026-10-05T14:03:12.000Z' };
        const callerRange = { start: '2026-01-01T00:00:00.000Z', end: '2026-01-31T23:59:59.999Z' };

        await searchInRealm({ query: 'παιδικοί σταθμοί', dateRange: callerRange, fallbackDateRange: fallback, config: { extractFilters: false } }, 'greece');

        expect(requestSentToElasticsearch().dateRange).toEqual(callerRange);
    });

    // An empty city list means "no city filter" to buildFilters, so an empty
    // extraction result must fall back to the realm rather than widen the
    // search past it.
    it('falls back to the realm when extraction returns no city', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: [], dateRange: undefined, locations: undefined });

        await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(REALM_CITIES);
    });

    // The model reads a realm-scoped city list but can still name anything.
    it('drops an extracted city from another realm', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['paris'], dateRange: undefined, locations: undefined });

        await searchInRealm({ query: 'ανακύκλωση στο Παρίσι' }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(REALM_CITIES);
    });
});

describe('searchInRealm — the authority filter', () => {
    const ROWS = [
        { id: 'athens', authorityType: 'municipality' as const },
        { id: 'chania', authorityType: 'municipality' as const },
        { id: 'attica', authorityType: 'region' as const },
    ];

    beforeEach(() => {
        getCitiesMock.mockResolvedValue(ROWS.map(row => ({ ...row, name: row.id })) as never);
        getCityAuthoritiesInRealmMock.mockImplementation(async (ids: string[]) => ROWS.filter(city => ids.includes(city.id)));
    });

    // The index has no field for the kind of authority: the filter is the
    // list of the city ids of that kind, as the realm cap is.
    it('keeps the cities of the requested kind from the realm list', async () => {
        await searchInRealm({ query: 'ανακύκλωση', authorityTypes: ['region'] }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['attica']);
        expect(processFiltersMock).toHaveBeenCalledWith(NO_EXTRACTED_FILTERS, 'greece', [ROWS[2]]);
    });

    it('searches every kind when the request names none', async () => {
        await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['athens', 'chania', 'attica']);
    });

    it('keeps a requested city only when it is of the requested kind', async () => {
        await searchInRealm({ query: 'ανακύκλωση', cityIds: ['athens', 'attica'], authorityTypes: ['municipality'] }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['athens']);
    });

    // An empty list would read as "no city filter" and search every realm.
    it('returns nothing when no city is of the requested kind', async () => {
        const response = await searchInRealm({ query: 'ανακύκλωση', cityIds: ['athens'], authorityTypes: ['region'] }, 'greece');

        expect(response).toEqual({ results: [], total: 0, dropped: 0, derivedFilters: {} });
        expect(esSearchMock).not.toHaveBeenCalled();
    });

    // "Χαλάνδρι" in the text must not bring a municipality into a search of
    // the regions, and the page must not show it as a derived filter.
    it('drops a city read from the text that is of another kind', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['athens'], dateRange: undefined, locations: undefined });

        const response = await searchInRealm({ query: 'ανακύκλωση στην Αθήνα', authorityTypes: ['region'] }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['attica']);
        expect(response.derivedFilters).toEqual({});
    });

    it('takes a city read from the text that is of the requested kind', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['attica'], dateRange: undefined, locations: undefined });

        const response = await searchInRealm({ query: 'ανακύκλωση Περιφέρεια Αττικής', authorityTypes: ['region'] }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(['attica']);
        expect(response.derivedFilters).toEqual({ cityIds: ['attica'] });
    });
});

describe('searchInRealm — realm isolation', () => {
    it('defaults an absent city filter to the realm', async () => {
        await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(REALM_CITIES);
    });

    // Narrowing to nothing is the safe outcome: an empty list would read as
    // "no city filter" and search every realm.
    it('returns nothing when every requested city is outside the realm', async () => {
        const response = await searchInRealm({ query: 'ανακύκλωση', cityIds: ['paris'] }, 'greece');

        expect(response).toEqual({ results: [], total: 0, dropped: 0, derivedFilters: {} });
        expect(esSearchMock).not.toHaveBeenCalled();
    });

    // The index holds no tier: the query names the realm's secondary bodies.
    it('passes the secondary bodies of the realm and the tier of the request to the query', async () => {
        await searchInRealm({ query: 'ανακύκλωση', tier: 'all' }, 'greece');

        expect(getSecondaryBodyIdsCachedMock).toHaveBeenCalledWith('greece');
        expect(buildSearchQueryMock.mock.calls[0][1]).toEqual(SECONDARY_IDS);
        expect(requestSentToElasticsearch().tier).toBe('all');
    });

    it('accepts a realm resolver as well as a realm', async () => {
        await searchInRealm({ query: 'ανακύκλωση' }, async () => 'greece');

        expect(extractFiltersMock).toHaveBeenCalledWith('ανακύκλωση', 'greece', undefined);
    });
});

describe('searchInRealm — reporting what the query text supplied', () => {
    it('reports a derived city', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: undefined, locations: undefined });

        const response = await searchInRealm({ query: 'ανακύκλωση στα Χανιά' }, 'greece');

        expect(response.derivedFilters).toEqual({ cityIds: ['chania'] });
    });

    it('reports a derived date range', async () => {
        const derived = { start: '2025-01-01T00:00:00.000Z', end: '2025-12-31T23:59:59.999Z' };
        processFiltersMock.mockResolvedValue({ cityIds: undefined, dateRange: derived, locations: undefined });

        const response = await searchInRealm({ query: 'προϋπολογισμός πέρσι' }, 'greece');

        expect(response.derivedFilters).toEqual({ dateRange: derived });
    });

    // A point names the place. A city read from the text could lie outside it,
    // and the two together matched nothing: "ανάπλαση πάρκων στο Χαλάνδρι" with
    // a point in Athens returned 0, against 6 without the city word.
    it('ignores a derived city when the caller sends a point, and keeps a derived period', async () => {
        const derived = { start: '2025-01-01T00:00:00.000Z', end: '2025-12-31T23:59:59.999Z' };
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: derived, locations: undefined });

        const response = await searchInRealm({
            query: 'πάρκα στα Χανιά πέρσι',
            location: { point: { lat: 37.98, lng: 23.73 }, radiusMeters: 3000 },
        }, 'greece');

        expect(requestSentToElasticsearch().cityIds).toEqual(REALM_CITIES);
        expect(requestSentToElasticsearch().dateRange).toEqual(derived);
        expect(response.derivedFilters).toEqual({ dateRange: derived });
    });

    // A filter the caller set is not derived, even when the query text names
    // one too — the merge kept the caller's, so that is what the pills show.
    it('reports nothing for a filter the caller set', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: undefined, locations: undefined });

        const response = await searchInRealm({ query: 'πάρκα Χανίων', cityIds: ['athens'] }, 'greece');

        expect(response.derivedFilters).toEqual({});
    });

    // An extracted place only boosts, so it reaches the query builder beside
    // the request, never inside it, and the response still reports it.
    it('boosts by a derived location and reports it, without filtering by it', async () => {
        const derived = [{ point: { lat: 37.5, lng: 22.7 }, radiusMeters: 2000 }];
        processFiltersMock.mockResolvedValue({ cityIds: undefined, dateRange: undefined, locations: derived });

        const response = await searchInRealm({ query: 'πάρκα Άργους' }, 'greece');

        expect(buildSearchQueryMock.mock.calls[0][3]).toEqual(derived);
        expect(requestSentToElasticsearch().location).toBeUndefined();
        expect(response.derivedFilters).toEqual({ locations: derived });
    });

    it('reports nothing when the realm default supplied the cities', async () => {
        const response = await searchInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(response.derivedFilters).toEqual({});
    });

    it('reports nothing when extraction is off', async () => {
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: undefined, locations: undefined });

        const response = await searchInRealm({ query: 'ανακύκλωση στα Χανιά', config: { extractFilters: false } }, 'greece');

        expect(response.derivedFilters).toEqual({});
    });
});

describe('searchSubjectsInRealm — retrieval', () => {
    const hit = (id: string, score: number) => ({ _score: score, _source: { id } });
    const released = (id: string, isReleased = true) => ({ id, councilMeeting: { released: isReleased } });

    const indexReturns = (hits: ReturnType<typeof hit>[], total = hits.length) => {
        esSearchMock.mockResolvedValue({ hits: { total: { value: total, relation: 'eq' }, hits }, took: 1 });
    };

    it('answers with the ids in relevance order, carrying their scores', async () => {
        indexReturns([hit('a', 9), hit('b', 4)]);
        findManyMock.mockResolvedValue([released('b'), released('a')]);

        const result = await searchSubjectsInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(result.hits).toEqual([{ id: 'a', score: 9 }, { id: 'b', score: 4 }]);
        expect(result.total).toBe(2);
        expect(result.dropped).toBe(0);
    });

    // The index can lag the database. A meeting unreleased after indexing still
    // matches the indexed released flag, so the hit has to be dropped here.
    it('drops a hit the database no longer marks released, and says so in the total', async () => {
        indexReturns([hit('a', 9), hit('b', 4)]);
        findManyMock.mockResolvedValue([released('a'), released('b', false)]);

        const result = await searchSubjectsInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(result.hits).toEqual([{ id: 'a', score: 9 }]);
        expect(result.total).toBe(1);
        expect(result.dropped).toBe(1);
    });

    it('drops a hit with no row behind it at all', async () => {
        indexReturns([hit('a', 9), hit('gone', 4)]);
        findManyMock.mockResolvedValue([released('a')]);

        const result = await searchSubjectsInRealm({ query: 'ανακύκλωση' }, 'greece');

        expect(result.hits).toEqual([{ id: 'a', score: 9 }]);
        expect(result.dropped).toBe(1);
    });

    // Retrieval exists so a caller can hydrate in its own shape. Reading whole
    // rows here would hand every caller the cost it was split out to avoid.
    it('reads only what the visibility check needs', async () => {
        indexReturns([hit('a', 9)]);
        findManyMock.mockResolvedValue([released('a')]);

        await searchSubjectsInRealm({ query: 'ανακύκλωση' }, 'greece');

        const [args] = findManyMock.mock.calls[0];
        expect(args.select).toEqual({ id: true, councilMeeting: { select: { released: true } } });
        expect(args.include).toBeUndefined();
    });

    it('reports what the query text supplied, like the hydrated search does', async () => {
        indexReturns([]);
        processFiltersMock.mockResolvedValue({ cityIds: ['chania'], dateRange: undefined, locations: undefined });

        const result = await searchSubjectsInRealm({ query: 'ανακύκλωση στα Χανιά' }, 'greece');

        expect(result.derivedFilters).toEqual({ cityIds: ['chania'] });
    });
});


describe('search matches cross the retrieval/hydration seam', () => {
    const NAME_FRAGMENT = 'Αίτηση για \uE000Αδειοδότηση\uE001 καταστήματος';
    const DESCRIPTION_FRAGMENT = 'Συζήτηση για την \uE000άδεια\uE001 λειτουργίας';
    const markedHit = {
        _score: 9,
        _source: { id: 'a' },
        highlight: { name: [NAME_FRAGMENT], description: [DESCRIPTION_FRAGMENT] },
    };
    const plainHit = { _score: 4, _source: { id: 'b' } };
    const released = (id: string) => ({ id, councilMeeting: { released: true } });

    beforeEach(() => {
        esSearchMock.mockResolvedValue({
            hits: { total: { value: 2, relation: 'eq' }, hits: [markedHit, plainHit] },
            took: 1,
        });
    });

    it('carries each marked field on the retrieval hit, and nothing for an unmarked hit', async () => {
        findManyMock.mockResolvedValue([released('a'), released('b')]);

        const result = await searchSubjectsInRealm(
            { query: 'άδεια', config: { enableHighlights: true } },
            'greece'
        );

        expect(result.hits).toStrictEqual([
            { id: 'a', score: 9, matches: { name: NAME_FRAGMENT, description: DESCRIPTION_FRAGMENT } },
            { id: 'b', score: 4, matches: undefined },
        ]);
    });

    it('hands the matches to the hydrated result', async () => {
        const row = (id: string) => ({
            id, location: null,
            councilMeeting: { id: 'm1', city: { id: 'athens' }, administrativeBody: null },
        });
        findManyMock
            .mockResolvedValueOnce([released('a'), released('b')])
            .mockResolvedValueOnce([row('a'), row('b')]);

        const response = await searchInRealm(
            { query: 'άδεια', config: { enableHighlights: true } },
            'greece'
        );

        expect(response.results.map(r => r.matches)).toEqual([
            { name: NAME_FRAGMENT, description: DESCRIPTION_FRAGMENT },
            undefined,
        ]);
    });
});

describe('searchSubjectsInRealm — the resolved index is gone', () => {
    it('re-reads the alias and searches again, and alerts on any other failure', async () => {
        esGetMappingMock
            .mockResolvedValueOnce(mappingOf('subjects-2026-08', 'opencouncil-multilingual-e5-small-elasticsearch'))
            .mockResolvedValueOnce(mappingOf('subjects-2026-10', '.jina-embeddings-v5-text-small'));
        esSearchMock
            .mockRejectedValueOnce({ meta: { body: { error: { type: 'index_not_found_exception' } } } })
            .mockResolvedValueOnce({ hits: { total: { value: 0, relation: 'eq' }, hits: [] }, took: 1 });

        await searchSubjectsInRealm({ query: 'πάρκα' }, 'greece');

        expect(buildSearchQueryMock.mock.calls.map(call => call[4]?.index)).toEqual(['subjects-2026-08', 'subjects-2026-10']);
        expect(sendErrorAdminAlertMock).not.toHaveBeenCalled();

        esSearchMock.mockRejectedValueOnce({ meta: { body: { error: { type: 'search_phase_execution_exception' } } } });
        await expect(searchSubjectsInRealm({ query: 'πάρκα' }, 'greece')).rejects.toBeDefined();
        expect(sendErrorAdminAlertMock).toHaveBeenCalledTimes(1);
    });
});

describe('searchSubjectsInRealm — failure alert', () => {
    // A filter the alert leaves out is a filter the person on call cannot see
    // when that filter is what Elasticsearch rejected.
    it('names the body and location filters of the failed search', async () => {
        esSearchMock.mockRejectedValue(new Error('index down'));

        await expect(searchSubjectsInRealm({
            query: 'πάρκα',
            administrativeBodyIds: ['body1'],
            administrativeBodyTypes: ['committee', 'community'],
            location: { point: { lat: 38, lng: 23.7 }, radiusMeters: 2000 },
        }, 'greece')).rejects.toThrow('Failed to execute search');

        expect(sendErrorAdminAlertMock.mock.calls[0][0].context).toMatchObject({
            administrativeBodyIds: 'body1',
            administrativeBodyTypes: 'committee, community',
            location: '38,23.7 within 2000m',
        });
    });

    // The log stores must not hold what a reader typed or where they searched.
    // The alert above keeps both, so that the team can repeat the search.
    it('keeps the query and the location out of the console, from the start to the failure', async () => {
        const lines: string[] = [];
        const spies = (['log', 'info', 'warn', 'error'] as const).map((method) =>
            jest.spyOn(console, method).mockImplementation((...args: unknown[]) => { lines.push(format(...args)); }));
        esSearchMock.mockRejectedValue(new Error('index down'));

        await expect(searchSubjectsInRealm({
            query: 'καναρίνι στην πλατεία',
            location: { point: { lat: 38.123456, lng: 23.765432 }, radiusMeters: 500 },
        }, 'greece')).rejects.toThrow('Failed to execute search');
        spies.forEach((spy) => spy.mockRestore());

        const output = lines.join('\n');
        expect(output).toContain('Session Failed');
        expect(output).not.toContain('καναρίνι');
        expect(output).not.toContain('38.123456');
    });
});

// One id names a search in the database row that keeps its text, in the log
// lines, in the alert and in the page's analytics events, so that each of them
// joins the text without holding it.
describe('searchSubjectsInRealm — the search id', () => {
    const captureLog = () => {
        const lines: string[] = [];
        const spy = jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(format(...args)); });
        return { output: () => lines.join('\n'), restore: () => spy.mockRestore() };
    };

    it('names a typed search with the id of the row it writes, in the log lines and in the answer', async () => {
        const log = captureLog();
        const result = await searchSubjectsInRealm({ query: 'ποδηλατόδρομος' }, 'greece');
        log.restore();

        expect(logSearchQueryMock).toHaveBeenCalledTimes(1);
        const [text, id] = logSearchQueryMock.mock.calls[0];
        expect(text).toBe('ποδηλατόδρομος');
        expect(result.searchId).toBe(id);
        expect(log.output()).toMatch(new RegExp(`Search Session Started \\{\\s+searchId: '${id}'`));
        expect(log.output()).toMatch(new RegExp(`Search Session Completed \\{\\s+searchId: '${id}'`));
        expect(log.output()).not.toContain('ποδηλατόδρομος');
    });

    it('takes the id that the page picked', async () => {
        const id = '7d0c7e4e-2b1a-4c55-9f3e-0a4b8a1c2d3e';

        const result = await searchSubjectsInRealm({ query: 'ποδηλατόδρομος' }, 'greece', { searchId: id });

        expect(logSearchQueryMock).toHaveBeenCalledWith('ποδηλατόδρομος', id);
        expect(result.searchId).toBe(id);
    });

    it('writes the row even when the realm fails to resolve, so the alert names a row that exists', async () => {
        const id = '7d0c7e4e-2b1a-4c55-9f3e-0a4b8a1c2d3e';

        await expect(searchSubjectsInRealm({ query: 'ποδηλατόδρομος' }, () => Promise.reject(new Error('no host')), { searchId: id }))
            .rejects.toThrow('Failed to execute search');

        expect(logSearchQueryMock).toHaveBeenCalledWith('ποδηλατόδρομος', id);
        expect(sendErrorAdminAlertMock.mock.calls[0][0].context).toMatchObject({ searchId: id });
    });

    it('names a repeat run with the id the page sends, without a second row', async () => {
        const id = '7d0c7e4e-2b1a-4c55-9f3e-0a4b8a1c2d3e';
        esSearchMock.mockRejectedValue(new Error('index down'));

        await expect(searchSubjectsInRealm({ query: 'ποδηλατόδρομος', config: { from: 20 } }, 'greece', { skipQueryLog: true, searchId: id }))
            .rejects.toThrow('Failed to execute search');

        expect(logSearchQueryMock).not.toHaveBeenCalled();
        expect(sendErrorAdminAlertMock.mock.calls[0][0].context).toMatchObject({ searchId: id });
    });

    it.each([
        ['a repeat that the page asks to skip', { query: 'ποδηλατόδρομος' }, { skipQueryLog: true }],
        ['a next page', { query: 'ποδηλατόδρομος', config: { from: 20 } }, undefined],
        ['a search with filters only', { query: '', cityIds: ['athens'] }, undefined],
    ] as const)('writes no row and gives no id for %s', async (_case, request, options) => {
        const result = await searchSubjectsInRealm(request as SearchRequest, 'greece', options);

        expect(logSearchQueryMock).not.toHaveBeenCalled();
        expect(result.searchId).toBeUndefined();
    });

    it('carries the id into the failure alert, so the team can read the text from the row', async () => {
        esSearchMock.mockRejectedValue(new Error('index down'));

        await expect(searchSubjectsInRealm({ query: 'ποδηλατόδρομος' }, 'greece')).rejects.toThrow('Failed to execute search');

        const [, id] = logSearchQueryMock.mock.calls[0];
        expect(sendErrorAdminAlertMock.mock.calls[0][0].context).toMatchObject({ searchId: id });
    });
});

describe('searchRelatedSubjectsInRealm', () => {
    const SEED = { id: 'seed', name: 'Κυκλοφοριακές ρυθμίσεις', cityId: 'athens', councilMeetingId: 'meeting-1', administrativeBodyType: null, tier: 'primary' as const };

    it('caps the query to the realm and passes the scope through', async () => {
        await searchRelatedSubjectsInRealm(SEED, 'other', 'greece');

        expect(getSecondaryBodyIdsCachedMock).toHaveBeenCalledWith('greece');
        expect(buildRelatedSubjectsQueryMock).toHaveBeenCalledWith(SEED, 'other', REALM_CITIES, SECONDARY_IDS, expect.objectContaining({ index: 'subjects-test', relatedMinSimilarity: 0.75 }));
        expect(esSearchMock).toHaveBeenCalled();
    });

    // The realm is in the key because the city set differs per realm; the
    // floor, the page size and the index are in it because no tag can name
    // a change to them. The tags name what changes the answer: the city
    // list, the seed's own meeting, and the meetings of every municipality
    // the scope searches.
    it('caches the index answer per subject, scope, realm, floor, size and index, under the tags that change it', async () => {
        await searchRelatedSubjectsInRealm(SEED, 'city', 'greece');

        expect(createCacheMock).toHaveBeenCalledWith(
            expect.any(Function),
            ['subject', 'seed', 'related', 'city', 'greece', 'primary', '0.75', '5', 'subjects-test'],
            { tags: ['cities:all', 'city:athens:meeting:meeting-1', 'city:athens:meetings'], revalidate: 86400 },
        );
    });

    // The alias moves to a rebuilt index without a deploy. Until it moves, the
    // old index embeds with the old model, so its floor applies, the query
    // names it, and its name keys the entries; after the swap all three
    // change together, and the old entries retire.
    it('queries, keys and gates by the index the alias serves, not by the build', async () => {
        esGetMappingMock.mockResolvedValue(mappingOf('subjects-2026-08', 'opencouncil-multilingual-e5-small-elasticsearch'));

        await searchRelatedSubjectsInRealm(SEED, 'city', 'greece');

        expect(buildRelatedSubjectsQueryMock).toHaveBeenCalledWith(SEED, 'city', REALM_CITIES, SECONDARY_IDS, expect.objectContaining({ index: 'subjects-2026-08', relatedMinSimilarity: 0.93 }));
        expect(createCacheMock.mock.calls[0][1]).toEqual(['subject', 'seed', 'related', 'city', 'greece', 'primary', '0.93', '5', 'subjects-2026-08']);
    });

    // The index a profile names can be deleted before the next refresh. The
    // answer from Elasticsearch names the condition; the stale profile goes
    // and the request runs once more under what the alias serves now.
    it('re-reads the alias and runs again when the resolved index is gone', async () => {
        esGetMappingMock
            .mockResolvedValueOnce(mappingOf('subjects-2026-08', 'opencouncil-multilingual-e5-small-elasticsearch'))
            .mockResolvedValueOnce(mappingOf('subjects-2026-10', '.jina-embeddings-v5-text-small'));
        esSearchMock
            .mockRejectedValueOnce({ meta: { body: { error: { type: 'index_not_found_exception' } } } })
            .mockResolvedValueOnce({ hits: { total: { value: 0, relation: 'eq' }, hits: [] }, took: 1 });

        await searchRelatedSubjectsInRealm(SEED, 'city', 'greece');

        expect(buildRelatedSubjectsQueryMock.mock.calls.map(call => call[4]?.index)).toEqual(['subjects-2026-08', 'subjects-2026-10']);
        expect(createCacheMock.mock.calls.map(call => call[1][8])).toEqual(['subjects-2026-08', 'subjects-2026-10']);
        expect(sendErrorAdminAlertMock).not.toHaveBeenCalled();
    });

    it('tags the other scope with the meetings of every other municipality of the realm', async () => {
        await searchRelatedSubjectsInRealm(SEED, 'other', 'greece');

        expect(createCacheMock).toHaveBeenCalledWith(
            expect.any(Function),
            ['subject', 'seed', 'related', 'other', 'greece', 'primary', '0.75', '5', 'subjects-test'],
            {
                tags: ['cities:all', 'city:athens:meeting:meeting-1', 'city:chania:meetings', 'city:argos:meetings'],
                revalidate: 86400,
            },
        );
    });

    // Next drops every tag past its ceiling, not the ones that fit, so the
    // per-city tags are cut to fit instead of dropped as a block.
    it('keeps as many per-city tags as fit under the tag ceiling', async () => {
        const many = Array.from({ length: 200 }, (_, i) => `city-${i}`);
        getListedCitiesCachedMock.mockResolvedValue([...many, 'athens'].map(id => ({ id })) as never);

        await searchRelatedSubjectsInRealm(SEED, 'other', 'greece');

        const { tags } = createCacheMock.mock.calls[0][2] as { tags: string[] };
        expect(tags).toHaveLength(128);
        expect(tags.slice(0, 2)).toEqual(['cities:all', 'city:athens:meeting:meeting-1']);
        expect(tags[2]).toBe('city:city-0:meetings');
    });

    it('re-checks visibility outside the cache, so a stale entry cannot show an unpublished subject', async () => {
        esSearchMock.mockResolvedValue({ hits: { total: { value: 1, relation: 'eq' }, hits: [{ _score: 0.95, _source: { id: 'stale' } }] }, took: 1 });
        findManyMock.mockResolvedValue([{ id: 'stale', councilMeeting: { released: false } }]);

        await searchRelatedSubjectsInRealm(SEED, 'city', 'greece');
        // The entry is written now; this visit is a cache hit.
        await expect(searchRelatedSubjectsInRealm(SEED, 'city', 'greece')).resolves.toEqual([]);

        expect(esSearchMock).toHaveBeenCalledTimes(1);
        expect(findManyMock).toHaveBeenCalledTimes(2);
    });

    // The index embeds the title before it applies the filter, so a scope
    // that can match nothing is answered without asking it.
    it('answers the other scope of a one-municipality realm without asking the index', async () => {
        getListedCitiesCachedMock.mockResolvedValue([{ id: 'athens' }] as never);

        await expect(searchRelatedSubjectsInRealm(SEED, 'other', 'greece')).resolves.toEqual([]);

        expect(esSearchMock).not.toHaveBeenCalled();
        expect(createCacheMock).not.toHaveBeenCalled();
    });

    describe('in a realm with a region', () => {
        const REGION_SEED = { ...SEED, id: 'region-seed', cityId: 'attica' };

        beforeEach(() => {
            getListedCitiesCachedMock.mockResolvedValue([
                ...REALM_CITY_ROWS,
                { id: 'attica', authorityType: 'region' },
                { id: 'crete', authorityType: 'region' },
            ] as never);
        });

        // The heading over the list reads "other municipalities". A regional
        // council is another authority, not another municipality.
        it('keeps the subjects of the regions out of the other municipalities', async () => {
            await searchRelatedSubjectsInRealm(SEED, 'other', 'greece');

            expect(buildRelatedSubjectsQueryMock.mock.calls[0][2]).toEqual(REALM_CITIES);
            expect((createCacheMock.mock.calls[0][2] as { tags: string[] }).tags)
                .toEqual(['cities:all', 'city:athens:meeting:meeting-1', 'city:chania:meetings', 'city:argos:meetings']);
        });

        // The heading of a region reads "Αλλού": its level may hold the
        // subjects of the municipalities and of the other regions.
        it('relates the subject of a region to every other authority', async () => {
            await searchRelatedSubjectsInRealm(REGION_SEED, 'other', 'greece');

            expect(buildRelatedSubjectsQueryMock.mock.calls[0][2]).toEqual([...REALM_CITIES, 'attica', 'crete']);
            expect((createCacheMock.mock.calls[0][2] as { tags: string[] }).tags).toEqual([
                'cities:all', 'city:attica:meeting:meeting-1',
                'city:athens:meetings', 'city:chania:meetings', 'city:argos:meetings', 'city:crete:meetings',
            ]);
        });

        it('keeps the city scope of a region inside the region', async () => {
            await searchRelatedSubjectsInRealm(REGION_SEED, 'city', 'greece');

            expect((createCacheMock.mock.calls[0][2] as { tags: string[] }).tags)
                .toEqual(['cities:all', 'city:attica:meeting:meeting-1', 'city:attica:meetings']);
        });
    });

    it('alerts a failure with the seed and the scope, not as a typed search', async () => {
        esSearchMock.mockRejectedValue(new Error('index down'));

        await expect(searchRelatedSubjectsInRealm(SEED, 'other', 'greece')).rejects.toThrow('Failed to execute search');

        expect(sendErrorAdminAlertMock).toHaveBeenCalledWith({
            source: 'Related subjects',
            error: 'index down',
            context: { query: SEED.name, subjectId: 'seed', cityId: 'athens', scope: 'other' },
        });
    });

    // A subject id from another tenant must not become a way to read that
    // tenant's neighbours: nothing is asked of the index at all.
    it('relates a subject outside the realm to nothing', async () => {
        await expect(searchRelatedSubjectsInRealm({ ...SEED, cityId: 'paris' }, 'city', 'greece')).resolves.toEqual([]);

        expect(esSearchMock).not.toHaveBeenCalled();
    });

    it('drops a hit whose meeting the database no longer marks released', async () => {
        esSearchMock.mockResolvedValue({ hits: { total: { value: 1, relation: 'eq' }, hits: [{ _score: 0.95, _source: { id: 'stale' } }] }, took: 1 });
        findManyMock.mockResolvedValueOnce([{ id: 'stale', councilMeeting: { released: false } }]);

        await expect(searchRelatedSubjectsInRealm(SEED, 'city', 'greece')).resolves.toEqual([]);
    });

    it('hydrates the surviving hits in relevance order, with their scores', async () => {
        esSearchMock.mockResolvedValue({
            hits: {
                total: { value: 2, relation: 'eq' },
                hits: [{ _score: 0.95, _source: { id: 'near' } }, { _score: 0.94, _source: { id: 'far' } }],
            },
            took: 1,
        });
        const meeting = { id: 'meeting-2', city: { id: 'athens' }, administrativeBody: null };
        findManyMock
            .mockResolvedValueOnce([
                { id: 'near', councilMeeting: { released: true } },
                { id: 'far', councilMeeting: { released: true } },
            ])
            .mockResolvedValueOnce([
                { id: 'far', location: null, councilMeeting: meeting },
                { id: 'near', location: null, councilMeeting: meeting },
            ]);

        const results = await searchRelatedSubjectsInRealm(SEED, 'city', 'greece');

        expect(results.map(r => [r.id, r.score])).toEqual([['near', 0.95], ['far', 0.94]]);
    });
});

describe('searchInRealm — calendar days of the date range', () => {
    const getCityTimezoneMock = getCityTimezone as jest.MockedFunction<typeof getCityTimezone>;

    it('reads the days in the zone of the one searched city', async () => {
        getCityTimezoneMock.mockResolvedValue('Europe/Belgrade');

        await searchInRealm({ cityIds: ['athens'], dateRange: { start: '2026-01-10', end: '2026-01-11' } }, 'greece');

        expect(getCityTimezoneMock).toHaveBeenCalledWith('athens');
        expect(requestSentToElasticsearch().dateRange)
            .toEqual({ start: '2026-01-09T23:00:00.000Z', end: '2026-01-11T22:59:59.999Z' });
    });

    it('reads the days in DEFAULT_TIMEZONE for more than one city', async () => {
        await searchInRealm({ query: 'πάρκα', dateRange: { start: '2026-01-10', end: '2026-01-11' } }, 'greece');

        expect(getCityTimezoneMock).not.toHaveBeenCalled();
        expect(requestSentToElasticsearch().dateRange)
            .toEqual({ start: '2026-01-09T22:00:00.000Z', end: '2026-01-11T21:59:59.999Z' });
    });

    it('reads the days of a range that the query text supplied', async () => {
        processFiltersMock.mockResolvedValue({
            cityIds: undefined, dateRange: { start: '2025-01-01', end: '2025-12-31' }, locations: undefined,
        });

        await searchInRealm({ query: 'προϋπολογισμός πέρσι' }, 'greece');

        expect(requestSentToElasticsearch().dateRange)
            .toEqual({ start: '2024-12-31T22:00:00.000Z', end: '2025-12-31T21:59:59.999Z' });
    });
});
