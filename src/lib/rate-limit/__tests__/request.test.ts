/** @jest-environment node */
jest.mock('next/headers', () => ({ headers: jest.fn() }));
const mockClaim = jest.fn();
jest.mock('../publicWork', () => ({ claimClientWork: (...args: unknown[]) => mockClaim(...args) }));

import { headers } from 'next/headers';
import { admitClient, admitPerson, personClient } from '../request';

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const requestFrom = (userAgent: string | null) => {
    const requestHeaders = new Headers(userAgent === null ? {} : { 'user-agent': userAgent });
    (headers as jest.Mock).mockResolvedValue(requestHeaders);
    return requestHeaders;
};

beforeEach(() => mockClaim.mockReset());

describe('admitPerson', () => {
    it('counts a browser against the surface', async () => {
        const requestHeaders = requestFrom(BROWSER);
        mockClaim.mockResolvedValue({ ok: true });

        expect(await admitPerson('geocode')).toEqual({ ok: true });
        expect(mockClaim).toHaveBeenCalledWith('geocode', requestHeaders);
    });

    it('names the wait of a browser past the cap', async () => {
        requestFrom(BROWSER);
        mockClaim.mockResolvedValue({ ok: false, cap: { name: 'client' }, retryAfterMs: 4000 });

        expect(await admitPerson('geocode')).toEqual({ ok: false, reason: 'cap', retryAfterMs: 4000 });
    });

    // A program shares its address with the readers of the same network, so
    // it must not reach the counter at all.
    it.each(['curl/8.5.0', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', null])(
        'refuses a program without counting it: %s',
        async (userAgent) => {
            requestFrom(userAgent);

            expect(await admitPerson('geocode')).toEqual({ ok: false, reason: 'automated' });
            expect(mockClaim).not.toHaveBeenCalled();
        },
    );
});

describe('personClient', () => {
    it("names the client of a person's browser, and counts nothing", async () => {
        requestFrom(BROWSER).set('do-connecting-ip', '203.0.113.50');

        expect(await personClient()).toEqual({ ok: true, client: '203.0.113.50' });
        expect(mockClaim).not.toHaveBeenCalled();
    });

    it.each(['curl/8.5.0', null])('refuses a program: %s', async (userAgent) => {
        requestFrom(userAgent);

        expect(await personClient()).toEqual({ ok: false, reason: 'automated' });
        expect(mockClaim).not.toHaveBeenCalled();
    });
});

describe('admitClient', () => {
    // The address fields of the signup: a browser that looks like a program must still get through.
    it.each([BROWSER, 'curl/8.5.0', null])('counts the client whatever sent the request: %s', async (userAgent) => {
        const requestHeaders = requestFrom(userAgent);
        mockClaim.mockResolvedValue({ ok: true });

        expect(await admitClient('places-autocomplete')).toBe(true);
        expect(mockClaim).toHaveBeenCalledWith('places-autocomplete', requestHeaders);
    });

    it('is false for a client past the cap', async () => {
        requestFrom(BROWSER);
        mockClaim.mockResolvedValue({ ok: false, cap: { name: 'client' }, retryAfterMs: 4000 });

        expect(await admitClient('places-autocomplete')).toBe(false);
    });
});
