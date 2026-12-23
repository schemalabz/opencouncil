// The paid parts of a search with a cache that keeps: a second request with
// the same key is a hit. The claims on the cap of the client and on the
// shared budgets must happen on a miss only, and a refusal must not be kept.
// filters.test.ts uses a pass-through cache, where every call is a miss.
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
// As unstable_cache: a value that the function returns is kept under its key,
// and a throw passes on with nothing kept.
const mockStore = new Map<string, unknown>();
jest.mock('@/lib/cache/index', () => ({
    createCache: (fn: () => Promise<unknown>, keys: string[]) => async () => {
        const key = keys.join('|');
        if (mockStore.has(key)) return mockStore.get(key);
        const value = await fn();
        mockStore.set(key, value);
        return value;
    },
}));
const mockBudget = jest.fn();
jest.mock('@/lib/rate-limit/publicWork', () => ({ claimSharedBudget: (...args: unknown[]) => mockBudget(...args) }));

import { aiChat } from '@/lib/ai';
import { getCity } from '@/lib/db/cities';
import { placeAutocomplete, placeDetails } from '@/lib/google/geo';
import { extractFilters, processFilters, NO_EXTRACTED_FILTERS, SearchBudgetSpentError } from '../filters';

const aiChatMock = aiChat as jest.MockedFunction<typeof aiChat>;
const suggestionsMock = placeAutocomplete as jest.MockedFunction<typeof placeAutocomplete>;
const detailsMock = placeDetails as jest.MockedFunction<typeof placeDetails>;
const spent = { ok: false, cap: { name: 'all', key: 'k', max: 1, windowMs: 1 }, retryAfterMs: 1000 };
const budgetsClaimed = () => mockBudget.mock.calls.map(([budget]) => budget);
const cities = (...ids: string[]) => ids.map(id => ({ id, authorityType: 'municipality' as const }));

beforeEach(() => {
    jest.clearAllMocks();
    mockStore.clear();
    mockBudget.mockResolvedValue({ ok: true });
    aiChatMock.mockResolvedValue({ result: { cityIds: ['athens'], dateRange: null, locationName: null }, usage: {} } as never);
    (getCity as jest.Mock).mockImplementation(async (id: string) => ({ id, name: id, geometry: { type: 'Point', coordinates: [0, 0] } }));
    suggestionsMock.mockResolvedValue({ status: 'OK', predictions: [{ place_id: 'p1', description: 'Πλατεία Συντάγματος' }] });
    detailsMock.mockResolvedValue({
        status: 'OK',
        result: { formatted_address: 'Πλατεία Συντάγματος', geometry: { location: { lat: 37.9, lng: 23.7 } } },
    });
});

describe('extractFilters with a cache that keeps', () => {
    // The search page searches at each pause in typing, and a link can carry
    // one query to many readers. Only the first reading of a text is paid.
    it('counts the first reading of a text only, against the client and against the budget', async () => {
        const claimReading = jest.fn().mockResolvedValue(true);

        const first = await extractFilters('σχολεία Άργους', 'greece', claimReading);
        const again = await extractFilters('  Σχολεία   Άργους ', 'greece', claimReading);

        expect(again).toEqual(first);
        expect(claimReading).toHaveBeenCalledTimes(1);
        expect(budgetsClaimed()).toEqual(['search-extraction']);
        expect(aiChatMock).toHaveBeenCalledTimes(1);
    });

    it('gives a client past its cap the reading that another reader paid for', async () => {
        await extractFilters('σχολεία Άργους', 'greece', jest.fn().mockResolvedValue(true));
        const pastCap = jest.fn().mockResolvedValue(false);

        expect(await extractFilters('σχολεία Άργους', 'greece', pastCap)).toEqual({ cityIds: ['athens'], dateRange: null, locationName: null });
        expect(pastCap).not.toHaveBeenCalled();
    });

    it.each([
        ['the cap of the client', () => extractFilters('σχολεία Άργους', 'greece', jest.fn().mockResolvedValue(false))],
        ['the shared budget', () => { mockBudget.mockResolvedValueOnce(spent); return extractFilters('σχολεία Άργους', 'greece'); }],
    ])('keeps no refusal of %s: the text is read when the window ends', async (_what, refusedReading) => {
        await expect(refusedReading()).rejects.toBeInstanceOf(SearchBudgetSpentError);
        expect(aiChatMock).not.toHaveBeenCalled();

        expect(await extractFilters('σχολεία Άργους', 'greece', jest.fn().mockResolvedValue(true))).toEqual({ cityIds: ['athens'], dateRange: null, locationName: null });
        expect(aiChatMock).toHaveBeenCalledTimes(1);
    });
});

describe('processFilters with a cache that keeps', () => {
    const withLocation = { ...NO_EXTRACTED_FILTERS, locationName: 'Πλατεία Συντάγματος' };

    it('counts the first lookup of a place in a municipality only', async () => {
        const first = await processFilters(withLocation, 'greece', cities('athens'));
        const again = await processFilters({ ...withLocation, locationName: ' πλατεία  συντάγματος' }, 'greece', cities('athens'));

        expect(again.locations).toEqual(first.locations);
        expect(budgetsClaimed()).toEqual(['search-geocode']);
        expect(suggestionsMock).toHaveBeenCalledTimes(1);
        expect(detailsMock).toHaveBeenCalledTimes(1);
    });

    it('keeps no refusal of the budget of search: the place is looked up when the window ends', async () => {
        mockBudget.mockResolvedValueOnce(spent);

        expect((await processFilters(withLocation, 'greece', cities('athens'))).locations).toBeUndefined();
        expect((await processFilters(withLocation, 'greece', cities('athens'))).locations).toEqual([
            { point: { lat: 37.9, lng: 23.7 }, radiusMeters: 2000 },
        ]);
    });
});
