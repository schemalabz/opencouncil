// filters.ts reaches the model, the database and Google Maps at module scope.
// Only the AI call matters here: these cases feed extractFilters a raw model
// response and assert what survives the boundary.
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/lib/ai', () => ({ aiChat: jest.fn() }));
jest.mock('@/lib/db/cities', () => ({
    getCities: jest.fn().mockResolvedValue([]),
    getCity: jest.fn(),
    filterCityIdsByRealm: jest.fn(),
}));
jest.mock('@/lib/google/geo', () => ({
    placeAutocomplete: jest.fn(),
    placeDetails: jest.fn(),
}));

import { aiChat } from '@/lib/ai';
import { getCity, filterCityIdsByRealm } from '@/lib/db/cities';
import { placeAutocomplete, placeDetails } from '@/lib/google/geo';
import { extractFilters, processFilters, NO_EXTRACTED_FILTERS } from '../filters';

const aiChatMock = aiChat as jest.MockedFunction<typeof aiChat>;

// The production response shape: aiChat parses the model's JSON and casts it,
// so `result` is whatever the model wrote.
const modelReturns = (result: unknown) => {
    aiChatMock.mockResolvedValue({ result, usage: {} } as never);
};

describe('extractFilters', () => {
    beforeEach(() => aiChatMock.mockReset());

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
            undefined,
            undefined,
            expect.objectContaining({ model: 'claude-haiku-4-5' }),
        );
        const { maxTokens } = aiChatMock.mock.calls[0][4] as { maxTokens: number };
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

    it('fills in the fields the model left out', async () => {
        modelReturns({ locationName: 'Άργος' });

        expect(await extractFilters('Άργος', 'greece')).toEqual({
            ...NO_EXTRACTED_FILTERS,
            locationName: 'Άργος',
        });
    });
});

describe('processFilters', () => {
    const getCityMock = getCity as jest.MockedFunction<typeof getCity>;
    const suggestionsMock = placeAutocomplete as jest.MockedFunction<typeof placeAutocomplete>;
    const detailsMock = placeDetails as jest.MockedFunction<typeof placeDetails>;
    const filterByRealmMock = filterCityIdsByRealm as jest.MockedFunction<typeof filterCityIdsByRealm>;

    beforeEach(() => {
        jest.clearAllMocks();
        filterByRealmMock.mockImplementation(async (ids: string[]) => ids);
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
        await processFilters(withLocation(null), 'greece', ['athens']);

        expect(getCityMock).toHaveBeenCalledTimes(1);
        expect(getCityMock).toHaveBeenCalledWith('athens', expect.anything());
    });

    it('geocodes against every candidate when the search covers the realm', async () => {
        await processFilters(withLocation(null), 'greece', ['athens', 'chania', 'argos']);

        expect(getCityMock).toHaveBeenCalledTimes(3);
    });

    it('prefers a city the query named over the candidates', async () => {
        await processFilters(withLocation(['chania']), 'greece', ['athens', 'argos']);

        expect(getCityMock).toHaveBeenCalledTimes(1);
        expect(getCityMock).toHaveBeenCalledWith('chania', expect.anything());
    });

    it('geocodes nothing when the query names no place', async () => {
        const result = await processFilters(NO_EXTRACTED_FILTERS, 'greece', ['athens']);

        expect(getCityMock).not.toHaveBeenCalled();
        expect(result.locations).toBeUndefined();
    });
});
