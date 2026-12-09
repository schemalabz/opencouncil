/** @jest-environment node */
import { NextRequest } from 'next/server';

jest.mock('@/lib/realm.server', () => ({ getRealm: async () => 'greece' }));
const mockGeocode = jest.fn();
jest.mock('@/lib/google/geo', () => ({ geocode: (...args: unknown[]) => mockGeocode(...args) }));
const mockAdmitPerson = jest.fn();
jest.mock('@/lib/rate-limit/request', () => ({ admitPerson: (...args: unknown[]) => mockAdmitPerson(...args) }));

import { GET } from '../route';

const ask = (q: string) => GET(new NextRequest(`https://opencouncil.gr/api/geocode?q=${encodeURIComponent(q)}`));

beforeEach(() => {
    jest.clearAllMocks();
    mockAdmitPerson.mockResolvedValue({ ok: true });
    jest.spyOn(console, 'error').mockImplementation(() => { });
});
afterEach(() => jest.restoreAllMocks());

describe('GET /api/geocode', () => {
    it('answers with the point of the first result', async () => {
        mockGeocode.mockResolvedValue({
            status: 'OK',
            results: [{ formatted_address: 'Πατησίων 100, Αθήνα', geometry: { location: { lat: 37.99, lng: 23.73 } } }],
        });

        const response = await ask('Πατησίων 100');

        expect(await response.json()).toEqual({ lng: 23.73, lat: 37.99, formatted: 'Πατησίων 100, Αθήνα' });
        expect(mockAdmitPerson).toHaveBeenCalledWith('geocode');
        expect(mockGeocode).toHaveBeenCalledWith({ address: 'Πατησίων 100', region: 'GR', language: 'el' });
    });

    it('refuses a program without a lookup', async () => {
        mockAdmitPerson.mockResolvedValue({ ok: false, reason: 'automated' });

        const response = await ask('Πατησίων 100');

        expect(response.status).toBe(429);
        expect(mockGeocode).not.toHaveBeenCalled();
    });

    it('tells a client past its cap when to come back', async () => {
        mockAdmitPerson.mockResolvedValue({ ok: false, reason: 'cap', retryAfterMs: 90_500 });

        const response = await ask('Πατησίων 100');

        expect(response.status).toBe(429);
        expect(response.headers.get('Retry-After')).toBe('91');
        expect(mockGeocode).not.toHaveBeenCalled();
    });

    it('refuses a text longer than an address before it counts', async () => {
        const response = await ask('α'.repeat(201));

        expect(response.status).toBe(400);
        expect(mockAdmitPerson).not.toHaveBeenCalled();
    });

    it('passes the status of a spent budget through, as any other Google failure', async () => {
        mockGeocode.mockResolvedValue({ status: 'OVER_QUERY_LIMIT', results: [] });

        const response = await ask('Πατησίων 100');

        expect(await response.json()).toEqual({ status: 'OVER_QUERY_LIMIT' });
    });

    // The limiter, or the outage alert for Google's own quota, reported the
    // refusal once already: a line for each request adds nothing.
    it('writes no error line for a refused lookup', async () => {
        mockGeocode.mockResolvedValue({ status: 'OVER_QUERY_LIMIT' });

        const response = await ask('Πατησίων 100');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'OVER_QUERY_LIMIT' });
        expect(console.error).not.toHaveBeenCalled();
    });

    it('still writes an error line when Google denies the request', async () => {
        mockGeocode.mockResolvedValue({ status: 'REQUEST_DENIED', error_message: 'expired', results: [] });

        const response = await ask('Πατησίων 100');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'REQUEST_DENIED' });
        expect(console.error).toHaveBeenCalledTimes(1);
        expect(console.error).toHaveBeenCalledWith('Geocode error:', 'REQUEST_DENIED', 'expired');
    });
});
