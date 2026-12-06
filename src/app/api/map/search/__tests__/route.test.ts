/** @jest-environment node */
jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn().mockResolvedValue('greece') }));
jest.mock('@/lib/search/core', () => ({ searchSubjectsInRealm: jest.fn() }));
// The admission has its own tests. Here it lets every search through as it came, unless a case says otherwise.
const mockAdmit = jest.fn();
jest.mock('@/lib/search/admission', () => ({ admitPublicSearch: (...args: unknown[]) => mockAdmit(...args) }));
jest.mock('@/lib/landing/landingCore', () => ({ SUBJECT_DOT_THRESHOLD: 300 }));
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: {} }));
// The real parser, so the route is tested with the rules the map endpoints use.
jest.mock('@/lib/db/subject', () => ({
    ...jest.requireActual('@/lib/db/subject'),
    getMapSubjects: jest.fn().mockResolvedValue([]),
    getGeneralSubjects: jest.fn().mockResolvedValue([]),
}));

import { GET } from '../route';
import { searchSubjectsInRealm } from '@/lib/search/core';

const searchMock = searchSubjectsInRealm as jest.Mock;
const NOW = '2026-10-05T14:03:12.000Z';
const MAP_ORIGIN = { surface: 'map', automated: false };

const get = (qs: string) => GET(new Request(`http://localhost/api/map/search?q=${encodeURIComponent('πάρκα')}&${qs}`));
const sent = () => searchMock.mock.calls[0][0];

beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date(NOW));
    searchMock.mockResolvedValue({ hits: [], total: 0, dropped: 0, derivedFilters: {} });
    mockAdmit.mockImplementation(async (_surface, request) => ({ ok: true, request, options: { origin: MAP_ORIGIN } }));
});
afterEach(() => jest.useRealTimers());

describe('GET /api/map/search filters', () => {
    it('searches the body types the map URL names, without the junk', async () => {
        await get('bodyType=committee,foo');

        expect(sent().administrativeBodyTypes).toEqual(['committee']);
    });

    // A malformed bound is dropped like an unknown body type: passed on, it
    // reached Elasticsearch as a range it rejects, a 500 and an alert.
    it('drops a malformed date bound and keeps the valid one', async () => {
        await get('dateFrom=abc&dateTo=2026-02-01');

        expect(sent().dateRange).toEqual({ start: '1970-01-01', end: '2026-02-01' });
    });

    it('sets no date range when both bounds are malformed', async () => {
        await get('dateFrom=abc&dateTo=2026-02-31');

        expect(sent().dateRange).toBeUndefined();
    });

    // The map's own list endpoints stop at the current moment.
    it('ends a range with only a start at the current moment', async () => {
        await get('dateFrom=2026-01-01');

        expect(sent().dateRange).toEqual({ start: '2026-01-01', end: NOW });
    });
});

// The quick-range pill. Without it a search under "14 days" returned subjects
// from every year the index holds.
describe('GET /api/map/search quick range', () => {
    it('searches the last days the pill names as the fallback window', async () => {
        await get('daysBack=14');

        expect(sent().dateRange).toBeUndefined();
        expect(sent().fallbackDateRange).toEqual({ start: '2026-09-21T14:03:12.000Z', end: NOW });
    });

    it('searches the last months the pill names as the fallback window', async () => {
        await get('monthsBack=3');

        expect(sent().fallbackDateRange).toEqual({ start: '2026-07-05T14:03:12.000Z', end: NOW });
    });

    it('sets no window for allTime', async () => {
        await get('allTime=true');

        expect(sent().fallbackDateRange).toBeUndefined();
    });

    it('sets no window when the request names none', async () => {
        await get('');

        expect(sent().fallbackDateRange).toBeUndefined();
    });

    // As the map's list endpoints read them: an explicit date replaces the pill.
    it('drops the pill when an explicit date is set', async () => {
        await get('dateFrom=2026-01-01&daysBack=14');

        expect(sent().dateRange).toEqual({ start: '2026-01-01', end: NOW });
        expect(sent().fallbackDateRange).toBeUndefined();
    });
});

describe('GET /api/map/search extract flag', () => {
    it.each([
        ['', true],
        ['extract=', false],
        ['extract=false', false],
        ['extract=0', false],
        ['extract=true', true],
        ['extract=maybe', true],
    ])('reads %p as extractFilters %p', async (qs, expected) => {
        await get(qs);

        expect(sent().config.extractFilters).toBe(expected);
    });
});

describe('GET /api/map/search as a public search', () => {
    it('admits the search as the map, and searches with what the admission gives back', async () => {
        const admitted = { query: 'πάρκα', config: { extractFilters: false } };
        mockAdmit.mockResolvedValue({ ok: true, request: admitted, options: { origin: MAP_ORIGIN } });

        await get('');

        expect(mockAdmit.mock.calls[0][0]).toBe('map');
        expect(mockAdmit.mock.calls[0][2]).toBeInstanceOf(Headers);
        expect(searchMock.mock.calls[0][0]).toBe(admitted);
        expect(searchMock.mock.calls[0][2]).toEqual({ origin: MAP_ORIGIN });
    });

    it('answers a client past its cap with 429 and the wait, and does not search', async () => {
        mockAdmit.mockResolvedValue({ ok: false, retryAfterMs: 1500 });

        const response = await get('');

        expect(response.status).toBe(429);
        expect(response.headers.get('Retry-After')).toBe('2');
        expect(searchMock).not.toHaveBeenCalled();
    });
});
