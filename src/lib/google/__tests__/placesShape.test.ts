import { isRefusedLookup, placeFrom, refusedLookup, suggestionsFrom, type GeocodeBody } from '../placesShape';

describe('a refused lookup', () => {
    // Google's own word for a spent quota, so Google's refusal and ours read the same.
    it('carries the status of a spent quota', () => {
        expect(refusedLookup()).toEqual({ status: 'OVER_QUERY_LIMIT' });
    });

    it('is told apart from every other answer', () => {
        const googleQuota: GeocodeBody = { status: 'OVER_QUERY_LIMIT', error_message: 'You have exceeded your daily request quota' };
        expect(isRefusedLookup(refusedLookup())).toBe(true);
        expect(isRefusedLookup(googleQuota)).toBe(true);
        expect(isRefusedLookup({ status: 'REQUEST_DENIED' })).toBe(false);
        expect(isRefusedLookup({ status: 'OK' })).toBe(false);
        expect(isRefusedLookup({})).toBe(false);
        expect(isRefusedLookup(undefined)).toBe(false);
    });

    it('stays a refusal in the suggestions that the address field reads', () => {
        expect(isRefusedLookup(suggestionsFrom(refusedLookup()).error)).toBe(true);
    });
});

describe('suggestionsFrom', () => {
    it('lists the predictions of an OK answer', () => {
        expect(suggestionsFrom({ status: 'OK', predictions: [{ place_id: 'p1', description: 'Πατησίων 100' }] })).toEqual({
            data: [{ id: 'p1', placeId: 'p1', text: 'Πατησίων 100' }],
        });
    });

    it('is an empty list without an error when Google knows no such place', () => {
        expect(suggestionsFrom({ status: 'ZERO_RESULTS' })).toEqual({ data: [] });
        expect(suggestionsFrom({ status: 'OK' })).toEqual({ data: [] });
    });

    // The address field picks its message from the status. A spent budget and
    // a client past its cap both arrive as OVER_QUERY_LIMIT, and read "limit reached".
    it('passes the status of a failed answer on, with the message of Google', () => {
        expect(suggestionsFrom({ status: 'OVER_QUERY_LIMIT', predictions: [] })).toEqual({
            data: [],
            error: { type: 'API_ERROR', message: 'Google API error: OVER_QUERY_LIMIT', status: 'OVER_QUERY_LIMIT' },
        });
        expect(suggestionsFrom({ status: 'REQUEST_DENIED', error_message: 'expired' }).error?.message).toBe('Google API error: REQUEST_DENIED: expired');
    });
});

describe('placeFrom', () => {
    it('is the address and the point as [lng, lat]', () => {
        expect(placeFrom({ status: 'OK', result: { formatted_address: 'Πατησίων 100', geometry: { location: { lat: 37.99, lng: 23.73 } } } }))
            .toEqual({ text: 'Πατησίων 100', coordinates: [23.73, 37.99] });
    });

    it.each([
        ['a failed lookup', { status: 'OVER_QUERY_LIMIT' }],
        ['an answer without a result', { status: 'OK' }],
        ['a place without a point', { status: 'OK', result: { formatted_address: 'Πατησίων 100' } }],
    ])('is null for %s', (_what, body) => {
        expect(placeFrom(body)).toBeNull();
    });
});
