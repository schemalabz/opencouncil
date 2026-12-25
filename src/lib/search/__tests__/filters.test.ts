// filters.ts reaches the model, the database and Google Maps at module scope.
// Only the AI call matters here: these cases feed extractFilters a raw model
// response and assert what survives the boundary.
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/lib/ai', () => ({ aiChat: jest.fn() }));
jest.mock('@/lib/db/cities', () => ({
    getCities: jest.fn().mockResolvedValue([]),
    getCity: jest.fn(),
}));
jest.mock('@/lib/db/cityAuthority', () => ({ getCityAuthoritiesInRealm: jest.fn() }));
jest.mock('@/lib/google/geo', () => ({
    placeAutocomplete: jest.fn(),
    placeDetails: jest.fn(),
}));
// A pass-through cache that records its keys: what a key holds decides which
// requests share one paid answer, and a thrown failure must reach the caller uncached.
const mockCacheKeys: string[][] = [];
const mockCacheOptions: { expected?: (error: unknown) => boolean; logKey?: string; tags?: string[] }[] = [];
// What the cache would keep: the value that the cached function returns, or nothing when it throws.
const mockKept: unknown[] = [];
// What the cached function threw: the real cache logs it unless `expected` accepts it.
const mockThrown: unknown[] = [];
jest.mock('@/lib/cache/index', () => ({
    createCache: (fn: () => Promise<unknown>, keys: string[], options: { expected?: (error: unknown) => boolean; logKey?: string }) => {
        mockCacheKeys.push(keys);
        mockCacheOptions.push(options);
        return async () => {
            try {
                const value = await fn();
                mockKept.push(value);
                return value;
            } catch (error) {
                mockThrown.push(error);
                throw error;
            }
        };
    },
}));
const mockBudget = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: (...args: unknown[]) => mockBudget(...args) }));

import { aiChat } from '@/lib/ai';
import { getCities, getCity } from '@/lib/db/cities';
import { getCityAuthoritiesInRealm } from '@/lib/db/cityAuthority';
import { placeAutocomplete, placeDetails } from '@/lib/google/geo';
import { extractFilters, processFilters, NO_EXTRACTED_FILTERS, SearchBudgetSpentError } from '../filters';

const aiChatMock = aiChat as jest.MockedFunction<typeof aiChat>;

// The production response shape: aiChat parses the model's JSON and casts it,
// so `result` is whatever the model wrote.
const modelReturns = (result: unknown) => {
    aiChatMock.mockResolvedValue({ result, usage: {} } as never);
};

const spent = { ok: false, cap: { name: 'all', key: 'k', max: 1, windowMs: 1 }, retryAfterMs: 1000 };

/** The ids of the cases that are regions; every other id is a municipality. */
const REGIONS = ['attica', 'crete'];
const cities = (...ids: string[]) => ids.map(id => ({ id, authorityType: REGIONS.includes(id) ? 'region' as const : 'municipality' as const }));

beforeEach(() => {
    mockCacheKeys.length = 0;
    mockCacheOptions.length = 0;
    mockKept.length = 0;
    mockThrown.length = 0;
    mockBudget.mockReset().mockResolvedValue({ ok: true });
});

describe('extractFilters', () => {
    beforeEach(() => aiChatMock.mockReset());

    // The same text gives the same reading, so a repeat must find the first
    // answer. A link that carries one query per subject is walked many times.
    it('keys the cached reading on the realm, the day and the words of the query', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);
        jest.useFakeTimers().setSystemTime(new Date('2026-11-19T10:00:00Z'));

        await extractFilters('  Πλατεία   Συντάγματος ', 'greece');
        await extractFilters('πλατεία συντάγματος', 'greece');
        await extractFilters('πλατεία συντάγματος', 'france');
        jest.useRealTimers();

        expect(mockCacheKeys[0]).toEqual(['search', 'extractedFilters', 'greece', '2026-11-19', 'πλατεία συντάγματος']);
        expect(mockCacheKeys[1]).toEqual(mockCacheKeys[0]);
        expect(mockCacheKeys[2]).not.toEqual(mockCacheKeys[0]);
    });

    // The cache logs its name on a miss, and the key holds the query.
    it('names the cache in the log without the words of the reader', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);

        await extractFilters('σχολεία Άργους', 'greece');

        expect(mockCacheOptions[0].logKey).toBe('search:extractedFilters:greece');
    });

    // The prompt depends on the city list: a region that becomes public adds
    // the region rule. A reading from before that change must not stay for a day.
    it('drops the kept readings when the city list of the realm changes', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);

        await extractFilters('σχολεία Άργους', 'greece');

        expect(mockCacheOptions[0].tags).toEqual(['cities:all', 'realm:greece:cities:all']);
    });

    it('counts each model call against the shared budget', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);

        await extractFilters('σχολεία Άργους', 'greece');

        expect(mockBudget).toHaveBeenCalledWith('search-extraction');
    });

    // Thrown, not answered: an answer would be cached, and the query would
    // stay unread after the budget is back.
    it('throws without a model call once the budget is spent', async () => {
        mockBudget.mockResolvedValue(spent);

        await expect(extractFilters('σχολεία Άργους', 'greece')).rejects.toBeInstanceOf(SearchBudgetSpentError);
        expect(aiChatMock).not.toHaveBeenCalled();
    });

    // The cache logs what its function throws. A spent budget is expected
    // under load, and one line per search would bury the log.
    it('tells the cache that a spent budget is no error to log', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);

        await extractFilters('σχολεία Άργους', 'greece');

        const [{ expected }] = mockCacheOptions;
        expect(expected?.(new SearchBudgetSpentError('search-extraction'))).toBe(true);
        expect(expected?.(new Error('the model is down'))).toBe(false);
    });

    // The search page searches at each pause in typing. The cap of a client
    // is on the readings that cost something, so it is asked here, where a
    // cached reading never arrives.
    it('asks the cap of the client before the shared budget, and before the model', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);
        const claimReading = jest.fn().mockResolvedValue(true);

        await extractFilters('σχολεία Άργους', 'greece', claimReading);

        expect(claimReading).toHaveBeenCalledTimes(1);
        expect(claimReading.mock.invocationCallOrder[0]).toBeLessThan(mockBudget.mock.invocationCallOrder[0]);
    });

    it('throws without a model call, and without a unit of the shared budget, for a client past its cap', async () => {
        const claimReading = jest.fn().mockResolvedValue(false);

        await expect(extractFilters('σχολεία Άργους', 'greece', claimReading)).rejects.toBeInstanceOf(SearchBudgetSpentError);
        expect(mockBudget).not.toHaveBeenCalled();
        expect(aiChatMock).not.toHaveBeenCalled();
    });

    // The log line of a refusal tells an operator which ceiling refused: the
    // cap of one client is not a spent budget.
    it('names the cap of the client, not the budget, when the client is past its cap', async () => {
        const claimReading = jest.fn().mockResolvedValue(false);

        const refusal = await extractFilters('σχολεία Άργους', 'greece', claimReading).catch((error: unknown) => error);

        expect(refusal).toMatchObject({ refusedBy: 'client cap' });
        expect((refusal as Error).message).not.toMatch(/budget is spent/);
    });

    it('passes a well-formed extraction through unchanged', async () => {
        modelReturns({
            cityIds: ['athens'],
            dateRange: { start: '2026-01-01', end: '2026-02-01' },
            locationName: 'Άργος',
        });

        expect(await extractFilters('σχολεία Άργους', 'greece')).toEqual({
            cityIds: ['athens'],
            dateRange: { start: '2026-01-01', end: '2026-02-01' },
            locationName: 'Άργος',
        });
    });

    // Extraction runs in front of every text search, so it is on the reader's
    // critical path — it must not silently move to a slower model.
    it('runs on the fast model with a small output cap', async () => {
        modelReturns(NO_EXTRACTED_FILTERS);

        await extractFilters('ανακύκλωση', 'greece');

        expect(aiChatMock).toHaveBeenCalledWith(
            expect.any(String),
            'ανακύκλωση',
            expect.objectContaining({ model: 'claude-haiku-4-5' }),
        );
        const { maxTokens } = aiChatMock.mock.calls[0][2] as { maxTokens: number };
        expect(maxTokens).toBeLessThanOrEqual(1024);
    });

    // Regression: buildSearchQuery reads locationName as a string, and it runs
    // outside the try/catch blocks that keep a failed extraction non-fatal, so a
    // non-string here returned a 500 (and a Discord alert) for a query the
    // lexical clauses could answer.
    it('drops a locationName that is not a string', async () => {
        modelReturns({ cityIds: null, dateRange: null, locationName: ['Άργος'] });

        expect((await extractFilters('πάρκα', 'greece')).locationName).toBeNull();
    });

    // One bad field must not cost the extraction its good ones.
    it('keeps the fields that are well formed when one is not', async () => {
        modelReturns({
            cityIds: ['athens'],
            dateRange: 'last month',
            locationName: 42,
        });

        expect(await extractFilters('τελευταία συνεδρίαση', 'greece')).toEqual({
            cityIds: ['athens'],
            dateRange: null,
            locationName: null,
        });
    });

    it.each([
        ['2026-01-01', '2026-02-01'],
        ['2026-01-01T00:00:00Z', '2026-01-31T23:59:59.999Z'],
        ['2026-01-01T00:00:00+02:00', '2026-01-31T23:59:59'],
        // Elasticsearch reads these too: seconds are optional, and a value
        // without a zone is UTC.
        ['2026-01-01T00:00+02:00', '2026-01-31T23:59Z'],
        ['2026-01-01T00:00', '2026-01-31T23:59'],
    ])('keeps an ISO 8601 range %s..%s', async (start, end) => {
        modelReturns({ cityIds: null, dateRange: { start, end }, locationName: null });

        expect((await extractFilters('πάρκα', 'greece')).dateRange).toEqual({ start, end });
    });

    // Elasticsearch reads the default date format of meeting_date, ISO 8601
    // only. Date.parse took these, and Elasticsearch cannot read them.
    it.each([
        ['January 2026', '2026-02-01'],
        ['2026-01-01', '2026/02/01'],
        ['2026-02-30', '2026-03-01'],
    ])('drops a range that is not ISO 8601: %s..%s', async (start, end) => {
        modelReturns({ cityIds: null, dateRange: { start, end }, locationName: null });

        expect((await extractFilters('πάρκα', 'greece')).dateRange).toBeNull();
    });

    it.each([null, 'not json at all', [], 7])(
        'falls back to no filters when the response is %p',
        async (result) => {
            modelReturns(result);

            expect(await extractFilters('πάρκα', 'greece')).toEqual(NO_EXTRACTED_FILTERS);
        }
    );

    // A kept answer stands for every reader of the query until the day ends.
    // A broken one must be asked again.
    it.each([
        ['a field of the wrong type', { cityIds: 'athens', dateRange: null, locationName: 'Άργος' }, { cityIds: null, dateRange: null, locationName: 'Άργος' }],
        ['a date that is not one', { cityIds: null, dateRange: { start: 'last month', end: 'now' }, locationName: null }, NO_EXTRACTED_FILTERS],
        ['a missing field', { cityIds: ['athens'] }, { cityIds: ['athens'], dateRange: null, locationName: null }],
        ['no object at all', ['athens'], NO_EXTRACTED_FILTERS],
    ])('uses what it can of an answer with %s, and does not keep it', async (_what, answer, usable) => {
        modelReturns(answer);

        expect(await extractFilters('σχολεία Άργους', 'greece')).toEqual(usable);
        expect(mockKept).toEqual([]);
    });

    // The cache prints what it does not expect, with the own fields of the
    // error. The fields of a bad answer hold the place that the reader named.
    it('keeps the place that the reader named out of the log of a bad answer', async () => {
        modelReturns({ cityIds: 'athens', dateRange: null, locationName: 'Πλατεία Δοκιμής' });
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

        await extractFilters('σχολεία Άργους', 'greece');

        expect(mockThrown).toHaveLength(1);
        expect(mockCacheOptions[0].expected?.(mockThrown[0])).toBe(true);
        expect(JSON.stringify([...warn.mock.calls, ...error.mock.calls])).not.toContain('Πλατεία Δοκιμής');
        warn.mockRestore();
        error.mockRestore();
    });

    it('keeps an answer of the right shape', async () => {
        const answer = { cityIds: ['athens'], dateRange: null, locationName: null };
        modelReturns(answer);

        await extractFilters('σχολεία Άργους', 'greece');

        expect(mockKept).toEqual([answer]);
    });

    it('fills in the fields the model left out', async () => {
        modelReturns({ locationName: 'Άργος' });

        expect(await extractFilters('Άργος', 'greece')).toEqual({
            ...NO_EXTRACTED_FILTERS,
            locationName: 'Άργος',
        });
    });
});

describe('the prompt of the filter extraction', () => {
    const getCitiesMock = getCities as jest.MockedFunction<typeof getCities>;
    const ATHENS = { id: 'athens', name: 'Αθήνα', name_en: 'Athens', name_municipality: 'Δήμος Αθηναίων', authorityType: 'municipality' };
    const ATTICA = { id: 'attica', name: 'Αττική', name_en: 'Attica', name_municipality: 'Περιφέρεια Αττικής', authorityType: 'region' };
    const promptSent = () => aiChatMock.mock.calls[0][0];

    beforeEach(() => {
        aiChatMock.mockReset();
        modelReturns(NO_EXTRACTED_FILTERS);
        jest.useFakeTimers().setSystemTime(new Date('2026-11-19T10:00:00Z'));
    });
    afterEach(() => {
        jest.useRealTimers();
        getCitiesMock.mockResolvedValue([]);
    });

    // A realm with no public region reads its queries exactly as before
    // regions: the text below is the prompt of that time, to the byte.
    it('is the prompt from before regions while the realm has no public region', async () => {
        getCitiesMock.mockResolvedValue([ATHENS] as never);

        await extractFilters('πάρκα', 'greece');

        expect(promptSent()).toBe(`Εξαγωγή Φίλτρων Αναζήτησης

Είστε ένας βοηθός εξαγωγής φίλτρων. Η δουλειά σας είναι να αναλύετε ερωτήσεις αναζήτησης και να εξάγετε σχετικά φίλτρα.
Επιστρέψτε ΜΟΝΟ ένα αντικείμενο JSON με την ακόλουθη δομή:
{
    "cityIds": string[] | null,
    "dateRange": { start: string, end: string } | null,
    "locationName": string | null
}

Κανόνες:
1. Συμπεριλάβετε μόνο φίλτρα που αναφέρονται ρητά ή σιωπηρά στην ερώτηση
2. Για ημερομηνίες, χρησιμοποιήστε μορφή ISO 8601
3. Για τα IDs των πόλεων, χρησιμοποιήστε τα ακριβή IDs από τη λίστα πόλεων
4. Για τοποθεσίες, εξάγετε μόνο το όνομα της τοποθεσίας (π.χ., "Πλατεία Συντάγματος", "Εθνικός Κήπος")
5. Επιστρέψτε null (όχι undefined) για οποιοδήποτε φίλτρο δεν βρέθηκε
6. Σημερινή ημερομηνία: 2026-11-19

Διαθέσιμες πόλεις:
- Αθήνα (Athens): athens`);
    });

    it('names the kind and the official name of each authority when the list holds a region', async () => {
        getCitiesMock.mockResolvedValue([ATHENS, ATTICA] as never);

        await extractFilters('πάρκα', 'greece');

        expect(promptSent()).toContain('- Αθήνα (Athens) [δήμος, επίσημο όνομα: Δήμος Αθηναίων]: athens');
        expect(promptSent()).toContain('- Αττική (Attica) [περιφέρεια, επίσημο όνομα: Περιφέρεια Αττικής]: attica');
    });

    // The rule that keeps "στην Αττική" from selecting the region, and
    // "Περιφέρεια Αττικής" from selecting Athens. The model applies it; this
    // case only holds the rule in the prompt.
    it('carries the rule about regions when the list holds a region', async () => {
        getCitiesMock.mockResolvedValue([ATHENS, ATTICA] as never);

        await extractFilters('πάρκα', 'greece');

        expect(promptSent()).toContain('7. Η λίστα έχει δήμους και περιφέρειες.');
        expect(promptSent()).toContain('Επιλέξτε περιφέρεια ΜΟΝΟ όταν η ερώτηση ονομάζει την ίδια την περιφέρεια');
        expect(promptSent()).toContain('δεν επιλέγει κανέναν φορέα και δεν είναι τοποθεσία');
        // A street or a square with the name of a region in it stays a place.
        expect(promptSent()).toContain('μένουν τοποθεσίες όπως στον κανόνα 4');
        expect(promptSent()).not.toContain('{{');
    });
});

describe('processFilters', () => {
    const getCityMock = getCity as jest.MockedFunction<typeof getCity>;
    const suggestionsMock = placeAutocomplete as jest.MockedFunction<typeof placeAutocomplete>;
    const detailsMock = placeDetails as jest.MockedFunction<typeof placeDetails>;
    const authoritiesInRealmMock = getCityAuthoritiesInRealm as jest.MockedFunction<typeof getCityAuthoritiesInRealm>;

    beforeEach(() => {
        jest.clearAllMocks();
        authoritiesInRealmMock.mockImplementation(async (ids: string[]) => ids.map(id => ({ id, authorityType: REGIONS.includes(id) ? 'region' : 'municipality' })));
        getCityMock.mockImplementation(async (id: string) => ({
            id,
            name: id,
            geometry: { type: 'Point', coordinates: [0, 0] },
        }) as never);
        suggestionsMock.mockResolvedValue({ status: 'OK', predictions: [{ place_id: 'p1', description: 'Πλατεία Συντάγματος' }] });
        detailsMock.mockResolvedValue({
            status: 'OK',
            result: { formatted_address: 'Πλατεία Συντάγματος', geometry: { location: { lat: 37.9, lng: 23.7 } } },
        });
    });

    const withLocation = (cityIds: string[] | null) => ({
        ...NO_EXTRACTED_FILTERS,
        cityIds,
        locationName: 'Πλατεία Συντάγματος',
    });

    // Each candidate costs a geometry read and two Google Places requests, so
    // the fan-out has to follow the search's own scope rather than the realm's.
    it('geocodes only against the cities the search covers', async () => {
        await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(getCityMock).toHaveBeenCalledTimes(1);
        expect(getCityMock).toHaveBeenCalledWith('athens', expect.anything());
    });

    it('geocodes against every candidate when the search covers the realm', async () => {
        await processFilters(withLocation(null), 'greece', cities('athens', 'chania', 'argos'));

        expect(getCityMock).toHaveBeenCalledTimes(3);
    });

    // A lookup is biased to the centre of the authority. The centre of a
    // region says nothing about a square, and the municipalities cover the
    // same ground, so a region adds no paid lookup to a search.
    it('geocodes against no region among the candidates', async () => {
        await processFilters(withLocation(null), 'greece', cities('athens', 'attica', 'chania', 'crete'));

        expect(getCityMock.mock.calls.map(([id]) => id)).toEqual(['athens', 'chania']);
        expect(mockBudget.mock.calls).toEqual([['search-geocode'], ['search-geocode']]);
    });

    it('asks Google nothing when every candidate is a region', async () => {
        const result = await processFilters(withLocation(null), 'greece', cities('attica', 'crete'));

        expect(suggestionsMock).not.toHaveBeenCalled();
        expect(mockBudget).not.toHaveBeenCalled();
        expect(result.locations).toBeUndefined();
    });

    // The query named the region, so the search covers the region. A lookup
    // for each municipality of the realm would pay for a boost that most of
    // them cannot use.
    it('asks Google nothing when the query names a region and no municipality', async () => {
        const result = await processFilters(withLocation(['attica']), 'greece', cities('athens', 'chania', 'attica'));

        expect(getCityMock).not.toHaveBeenCalled();
        expect(suggestionsMock).not.toHaveBeenCalled();
        expect(mockBudget).not.toHaveBeenCalled();
        expect(result).toEqual({ cityIds: ['attica'], dateRange: undefined, locations: undefined });
    });

    it('geocodes against the municipality when the query names a region and a municipality', async () => {
        await processFilters(withLocation(['attica', 'chania']), 'greece', cities('athens', 'attica'));

        expect(getCityMock).toHaveBeenCalledTimes(1);
        expect(getCityMock).toHaveBeenCalledWith('chania', expect.anything());
    });

    it('prefers a city the query named over the candidates', async () => {
        await processFilters(withLocation(['chania']), 'greece', cities('athens', 'argos'));

        expect(getCityMock).toHaveBeenCalledTimes(1);
        expect(getCityMock).toHaveBeenCalledWith('chania', expect.anything());
    });

    it('caches the point of a place per municipality, country, language and name', async () => {
        const result = await processFilters(withLocation(null), 'greece', cities('athens', 'chania'));

        expect(mockCacheKeys).toEqual([
            ['search', 'placeNearCity', 'athens', 'GR', 'el', 'πλατεία συντάγματος'],
            ['search', 'placeNearCity', 'chania', 'GR', 'el', 'πλατεία συντάγματος'],
        ]);
        expect(result.locations).toEqual([
            { point: { lat: 37.9, lng: 23.7 }, radiusMeters: 2000 },
            { point: { lat: 37.9, lng: 23.7 }, radiusMeters: 2000 },
        ]);
    });

    // The lookups used the defaults of the browser fields, Greece and Greek,
    // whatever the realm: a French query found nothing.
    it('names the place cache in the log without the place that the reader named', async () => {
        await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(mockCacheOptions[0].logKey).toBe('search:placeNearCity:athens');
    });

    it('asks Google in the country and the language of the realm', async () => {
        await processFilters(withLocation(null), 'france', cities('paris'));

        expect(suggestionsMock).toHaveBeenCalledWith(expect.objectContaining({ country: 'FR', language: 'fr' }));
        expect(detailsMock).toHaveBeenCalledWith({ placeId: 'p1', language: 'fr' });
    });

    it('counts one lookup per municipality against the budget of search', async () => {
        await processFilters(withLocation(null), 'greece', cities('athens', 'chania', 'argos'));

        expect(mockBudget.mock.calls).toEqual([['search-geocode'], ['search-geocode'], ['search-geocode']]);
    });

    it('asks Google nothing once the budget of search is spent, and gives no boost', async () => {
        mockBudget.mockResolvedValue(spent);
        const errors = jest.spyOn(console, 'error').mockImplementation(() => { });

        const result = await processFilters(withLocation(null), 'greece', cities('athens', 'chania'));

        expect(result.locations).toBeUndefined();
        expect(suggestionsMock).not.toHaveBeenCalled();
        // Expected under load: the limiter reports it once, the log stays quiet.
        expect(errors).not.toHaveBeenCalled();
        errors.mockRestore();
    });

    // The lookup did not leave (our budget), or Google has no quota left.
    // Either way it is the same for each municipality of the search.
    it.each([
        ['the suggestions', () => suggestionsMock.mockResolvedValue({ status: 'OVER_QUERY_LIMIT', predictions: [] })],
        ['the details', () => detailsMock.mockResolvedValue({ status: 'OVER_QUERY_LIMIT' })],
    ])('takes a spent quota of %s as a spent budget: no boost, no error in the log, nothing kept', async (_what, spendIt) => {
        spendIt();
        const errors = jest.spyOn(console, 'error').mockImplementation(() => { });

        const result = await processFilters(withLocation(null), 'greece', cities('athens', 'chania'));

        expect(result.locations).toBeUndefined();
        expect(errors).not.toHaveBeenCalled();
        expect(mockKept).toEqual([]);
        errors.mockRestore();
    });

    it('keeps "no such place", and keeps no failure', async () => {
        suggestionsMock.mockResolvedValueOnce({ status: 'ZERO_RESULTS' }).mockResolvedValueOnce({ status: 'REQUEST_DENIED' });
        jest.spyOn(console, 'error').mockImplementation(() => { });

        await processFilters(withLocation(null), 'greece', cities('athens', 'chania'));

        expect(mockKept).toEqual([null]);
        jest.restoreAllMocks();
    });

    it('gives no boost when Google knows no such place near the municipality', async () => {
        suggestionsMock.mockResolvedValue({ status: 'ZERO_RESULTS' });

        const result = await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(result.locations).toBeUndefined();
        expect(detailsMock).not.toHaveBeenCalled();
    });

    it.each([
        ['the suggestions', () => suggestionsMock.mockResolvedValue({ status: 'REQUEST_DENIED' })],
        ['the details', () => detailsMock.mockResolvedValue({ status: 'INVALID_REQUEST' })],
    ])('gives no boost when %s fail, and the search goes on', async (_what, fail) => {
        fail();
        jest.spyOn(console, 'error').mockImplementation(() => { });

        const result = await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(result.locations).toBeUndefined();
        jest.restoreAllMocks();
    });

    it('geocodes nothing when the query names no place', async () => {
        const result = await processFilters(NO_EXTRACTED_FILTERS, 'greece', cities('athens'));

        expect(getCityMock).not.toHaveBeenCalled();
        expect(result.locations).toBeUndefined();
    });

    // A failed request is no answer. Kept, it would stand as "no such place"
    // for every search of that name in that municipality for thirty days.
    it('keeps no failure of the details of a place', async () => {
        detailsMock.mockResolvedValue({ status: 'INVALID_REQUEST' });
        const errors = jest.spyOn(console, 'error').mockImplementation(() => { });

        await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(mockKept).toEqual([]);
        errors.mockRestore();
    });

    it('counts nothing against the budget of search for a municipality without a boundary', async () => {
        getCityMock.mockResolvedValue({ id: 'athens', name: 'athens', geometry: null } as never);

        await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(mockBudget).not.toHaveBeenCalled();
        expect(suggestionsMock).not.toHaveBeenCalled();
    });

    it('looks up no place name of one character', async () => {
        await processFilters({ ...NO_EXTRACTED_FILTERS, locationName: ' α ' }, 'greece', cities('athens'));

        expect(mockBudget).not.toHaveBeenCalled();
        expect(suggestionsMock).not.toHaveBeenCalled();
    });

    it('keeps a reading for a day, and the point of a place for thirty days or until the boundary changes', async () => {
        aiChatMock.mockResolvedValue({ result: NO_EXTRACTED_FILTERS, usage: {} } as never);

        await extractFilters('σχολεία Άργους', 'greece');
        await processFilters(withLocation(null), 'greece', cities('athens'));

        expect(mockCacheOptions[0]).toMatchObject({ revalidate: 24 * 60 * 60 });
        expect(mockCacheOptions[1]).toMatchObject({ revalidate: 30 * 24 * 60 * 60, tags: ['city:athens:geometry'] });
    });
});
