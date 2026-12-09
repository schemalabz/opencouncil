/** @jest-environment node */
const mockClaim = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({
    claimClientWork: (surface: string, headers: Headers) => mockClaim(surface, headers),
    claimClientWorkAt: (surface: string, client: string | null) => mockClaim(surface, client),
}));

import { admitPublicSearch } from '../admission';
import { MAX_EXTRACTION_QUERY_LENGTH } from '@/lib/zod-schemas/search';

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
let requestHeaders = new Headers();
const requestFrom = (userAgent: string | null) => {
    requestHeaders = new Headers({
        'do-connecting-ip': '203.0.113.9',
        ...(userAgent !== null && { 'user-agent': userAgent }),
    });
};

const refused = { ok: false, cap: { name: 'client' }, retryAfterMs: 7000 };
/** Every surface inside its cap, except the ones named. */
const capsRefuse = (...surfaces: string[]) =>
    mockClaim.mockImplementation(async (surface: string) => (surfaces.includes(surface) ? refused : { ok: true }));
const claimed = () => mockClaim.mock.calls.map(([surface]) => surface);

beforeEach(() => {
    jest.clearAllMocks();
    capsRefuse();
    requestFrom(BROWSER);
});

describe('admitPublicSearch', () => {
    it("reads a person's question for filters, and says where the search came from", async () => {
        const admission = await admitPublicSearch('page', { query: 'σχολεία Άργους' }, requestHeaders);

        expect(admission).toEqual({
            ok: true,
            request: { query: 'σχολεία Άργους', config: { extractFilters: true } },
            options: {
                origin: { surface: 'page', automated: false },
                skipQueryLog: false,
                claimReading: expect.any(Function),
            },
        });
        // Only the search is counted here. A reading is counted when it is paid.
        expect(claimed()).toEqual(['search']);
    });

    // The search page searches at each pause in typing, and most readings
    // are answered from the cache. Counting each at the door cut a reader
    // off after a few questions.
    it('hands the search a claim on the cap of the client, for a reading that is paid', async () => {
        const admission = await admitPublicSearch('page', { query: 'σχολεία Άργους' }, requestHeaders);
        if (!admission.ok) throw new Error('not admitted');
        mockClaim.mockClear();

        expect(await admission.options.claimReading?.()).toBe(true);
        expect(mockClaim).toHaveBeenCalledWith('search-extraction', '203.0.113.9');

        capsRefuse('search-extraction');
        expect(await admission.options.claimReading?.()).toBe(false);
    });

    it('refuses a client past its cap on searches, before it counts a reading', async () => {
        capsRefuse('search');

        expect(await admitPublicSearch('page', { query: 'σχολεία Άργους' }, requestHeaders)).toEqual({ ok: false, retryAfterMs: 7000 });
        expect(claimed()).toEqual(['search']);
    });

    // The cap is per client, and the headers of the request name the client.
    it('counts the search against the client of the request', async () => {
        await admitPublicSearch('map', { query: 'πάρκα' }, requestHeaders);

        expect(mockClaim.mock.calls[0][0]).toBe('search');
        expect(mockClaim.mock.calls[0][1]).toBe(requestHeaders);
    });

    it('reads a text of the longest length that is still a question', async () => {
        const admission = await admitPublicSearch('api', { query: 'α'.repeat(MAX_EXTRACTION_QUERY_LENGTH) }, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { config: { extractFilters: true } } });
    });

    it('keeps the rest of the config of the caller', async () => {
        const admission = await admitPublicSearch('map', { query: 'σχολεία Άργους', config: { size: 300 } }, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { config: { extractFilters: true, size: 300 } } });
    });

    // The request of a Server Action is whatever a browser sends.
    it.each([[{ a: 1 }], [42], [['x']]])('searches without a text when the query is not one: %p', async (query) => {
        const admission = await admitPublicSearch('page', { query } as never, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { query: undefined, config: { extractFilters: false } } });
    });

    it('sends only the start of a text that is longer than any question to the index', async () => {
        const admission = await admitPublicSearch('page', { query: 'α'.repeat(5000) }, requestHeaders);

        expect(admission.ok && admission.request.query).toHaveLength(1000);
    });

    // The incident: a link on every subject page led to a search for its
    // title, and each crawler that followed it started a model call.
    it.each(['page', 'map'] as const)('reads nothing for a crawler on %s, and keeps its query out of the log', async (surface) => {
        requestFrom(GOOGLEBOT);

        const admission = await admitPublicSearch(surface, { query: 'Ανάπλαση πλατείας Συντάγματος' }, requestHeaders);

        expect(admission).toMatchObject({
            ok: true,
            request: { config: { extractFilters: false } },
            options: { origin: { surface, automated: true }, skipQueryLog: true },
        });
        expect(claimed()).toEqual(['search']);
    });

    it('treats a request with no user agent on the page as a program', async () => {
        requestFrom(null);

        const admission = await admitPublicSearch('page', { query: 'πάρκα' }, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { config: { extractFilters: false } }, options: { origin: { automated: true } } });
    });

    // The API is for programs. Their user agent decides nothing; the caps do.
    it.each(['python-requests/2.32', 'curl/8.5.0', null])('reads the question of a program on the API: %s', async (userAgent) => {
        requestFrom(userAgent);

        const admission = await admitPublicSearch('api', { query: 'σχολεία Άργους' }, requestHeaders);

        expect(admission).toMatchObject({
            ok: true,
            request: { config: { extractFilters: true } },
            options: { origin: { surface: 'api', automated: false }, skipQueryLog: false },
        });
    });

    it('keeps the choice of a caller that turned the reading off, and counts no reading', async () => {
        const admission = await admitPublicSearch('api', { query: 'πάρκα', config: { extractFilters: false } }, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { config: { extractFilters: false } } });
        expect(claimed()).toEqual(['search']);
    });

    it.each([undefined, '', '   '])('reads nothing when there is no text to read: %p', async (query) => {
        const admission = await admitPublicSearch('page', { query }, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { config: { extractFilters: false } } });
        expect(claimed()).toEqual(['search']);
    });

    it('reads nothing out of a text too long to be a question', async () => {
        const admission = await admitPublicSearch('api', { query: 'α'.repeat(MAX_EXTRACTION_QUERY_LENGTH + 1) }, requestHeaders);

        expect(admission).toMatchObject({ ok: true, request: { config: { extractFilters: false } } });
        expect(claimed()).toEqual(['search']);
    });

    it('keeps a query log that the caller already skipped', async () => {
        const admission = await admitPublicSearch('page', { query: 'πάρκα' }, requestHeaders, { skipQueryLog: true });

        expect(admission).toMatchObject({ ok: true, options: { skipQueryLog: true } });
    });

    // The request record of the same trace holds the user agent. A log line holds no value of the request.
    it('says in the origin only the entry point and whether a program sent it', async () => {
        const admission = await admitPublicSearch('page', { query: 'πάρκα' }, requestHeaders);

        expect(admission.ok && admission.options.origin).toEqual({ surface: 'page', automated: false });
    });

    it('keeps the id that the page gave the search', async () => {
        const admission = await admitPublicSearch('page', { query: 'πάρκα' }, requestHeaders, { searchId: 'a-search-id' });

        expect(admission).toMatchObject({ ok: true, options: { searchId: 'a-search-id' } });
    });
});
