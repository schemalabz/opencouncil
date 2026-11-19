/** @jest-environment node */

/**
 * The three public entry points of search, with the real admission. Only the
 * counter and the index are replaced. Each entry point must hand the
 * admission the headers of its own request: they name the client that the
 * cap counts, and the user agent that decides whether the query is read.
 */

const BLOCKED = '203.0.113.9';
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

let mockActionHeaders = new Headers();
jest.mock('next/headers', () => ({ headers: async () => mockActionHeaders }));
jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn().mockResolvedValue('greece') }));
jest.mock('@/lib/search/core', () => ({ searchInRealm: jest.fn(), searchSubjectsInRealm: jest.fn() }));
// The counter refuses one client on `search`, by the address that the edge named.
jest.mock('@/lib/rate-limit/publicWork', () => ({
    claimClientWork: async (_surface: string, headers: Headers) =>
        headers.get('do-connecting-ip') === '203.0.113.9' ? { ok: false, cap: { name: 'client' }, retryAfterMs: 7000 } : { ok: true },
    claimClientWorkAt: async () => ({ ok: true }),
}));
jest.mock('@/lib/landing/landingCore', () => ({ SUBJECT_DOT_THRESHOLD: 300 }));
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/db/subject', () => ({
    ...jest.requireActual('@/lib/db/subject'),
    getMapSubjects: jest.fn().mockResolvedValue([]),
    getGeneralSubjects: jest.fn().mockResolvedValue([]),
}));

import { NextRequest } from 'next/server';
import { search } from '@/lib/search';
import { searchInRealm, searchSubjectsInRealm } from '@/lib/search/core';
import { POST as apiSearch } from '@/app/api/search/route';
import { GET as mapSearch } from '@/app/api/map/search/route';

const hydrated = searchInRealm as jest.Mock;
const hits = searchSubjectsInRealm as jest.Mock;

type Outcome = { refused: boolean; retryAfter?: string | null };
type EntryPoint = { name: string; index: jest.Mock; ask: (headers: Record<string, string>) => Promise<Outcome> };

const ENTRY_POINTS: EntryPoint[] = [
    {
        name: 'the search() Server Action',
        index: hydrated,
        ask: async (headers) => {
            mockActionHeaders = new Headers(headers);
            const response = await search({ query: 'σχολεία Άργους' });
            return { refused: response.limited !== undefined };
        },
    },
    {
        name: 'POST /api/search',
        index: hydrated,
        ask: async (headers) => {
            const response = await apiSearch(new NextRequest('http://localhost/api/search', {
                method: 'POST',
                body: JSON.stringify({ query: 'σχολεία Άργους' }),
                headers,
            }));
            return { refused: response.status === 429, retryAfter: response.headers.get('Retry-After') };
        },
    },
    {
        name: 'GET /api/map/search',
        index: hits,
        ask: async (headers) => {
            const response = await mapSearch(new Request(`http://localhost/api/map/search?q=${encodeURIComponent('σχολεία Άργους')}`, { headers }));
            return { refused: response.status === 429, retryAfter: response.headers.get('Retry-After') };
        },
    },
];

beforeEach(() => {
    jest.clearAllMocks();
    hydrated.mockResolvedValue({ results: [], total: 0, dropped: 0, derivedFilters: {} });
    hits.mockResolvedValue({ hits: [], total: 0, dropped: 0, derivedFilters: {} });
});

describe.each(ENTRY_POINTS)('$name', ({ index, ask }) => {
    it('refuses the client that is past its cap, and searches for another client', async () => {
        expect((await ask({ 'do-connecting-ip': BLOCKED, 'user-agent': BROWSER })).refused).toBe(true);
        expect(index).not.toHaveBeenCalled();

        expect((await ask({ 'do-connecting-ip': '198.51.100.7', 'user-agent': BROWSER })).refused).toBe(false);
        expect(index).toHaveBeenCalledTimes(1);
    });

    it('says in the log of the search which client kind sent it', async () => {
        await ask({ 'do-connecting-ip': '198.51.100.7', 'user-agent': BROWSER });

        expect(index.mock.calls[0][2].origin.automated).toBe(false);
    });
});

describe.each(ENTRY_POINTS.filter(({ name }) => !name.startsWith('POST')))('$name, which only a browser reaches', ({ index, ask }) => {
    it('reads the question of a browser, and not the query of a crawler', async () => {
        await ask({ 'do-connecting-ip': '198.51.100.7', 'user-agent': BROWSER });
        await ask({ 'do-connecting-ip': '198.51.100.7', 'user-agent': GOOGLEBOT });

        expect(index.mock.calls[0][0].config.extractFilters).toBe(true);
        expect(index.mock.calls[1][0].config.extractFilters).toBe(false);
        expect(index.mock.calls[1][2]).toMatchObject({ skipQueryLog: true, origin: { automated: true } });
    });
});

describe('the wait of a refused client', () => {
    it.each(ENTRY_POINTS.filter(({ name }) => name !== 'the search() Server Action'))('is in the Retry-After header of $name', async ({ ask }) => {
        expect((await ask({ 'do-connecting-ip': BLOCKED, 'user-agent': BROWSER })).retryAfter).toBe('7');
    });
});
