/** @jest-environment node */
jest.mock('@/env.mjs', () => ({ env: {} }));
// No Valkey here, so the window is the one in the process.
jest.mock('@/lib/cache/valkey', () => ({ cacheAcquire: async () => 'unavailable', isCacheConfigured: () => false }));
const mockAlert = jest.fn();
jest.mock('@/lib/discord-core', () => ({ sendAdminAlert: (...args: unknown[]) => mockAlert(...args) }));

import * as z from 'zod';
import { claimRequestErrorAlert, MAX_REQUEST_ERROR_ALERTS, REQUEST_ERROR_ALERT_WINDOW_S } from '@/lib/requestErrorAlert';

const action = { routeType: 'action', routePath: '/[locale]/search' };

beforeAll(() => jest.useFakeTimers());
// The window of one case is over when the next case starts.
afterEach(() => jest.advanceTimersByTime(REQUEST_ERROR_ALERT_WINDOW_S * 1000));
afterAll(() => jest.useRealTimers());

const failOn = (input: string) => new Error(`Bad input: ${input}`);
const claimAll = async (errors: unknown[], route = action) => {
    const claims: boolean[] = [];
    for (const error of errors) claims.push(await claimRequestErrorAlert(error, route));
    return claims;
};

describe('claimRequestErrorAlert', () => {
    it('alerts once for errors from one place, whatever the caller sent', async () => {
        const inputs = ['a', 'b', 'c\n    at fake (/x.js:1:1)', 'd\n    at other (/y.js:2:2)', "$&$'"];
        expect(await claimAll(inputs.map((input) => failOn(input)))).toEqual([true, false, false, false, false]);
    });

    it('alerts once for a zod parse that fails in different ways', async () => {
        const schema = z.object({ lat: z.number().max(90) });
        const errors = [{ lat: 999 }, { lat: 'x' }, {}, null].map((input) => {
            try { return schema.parse(input); } catch (error) { return error; }
        });
        expect(await claimAll(errors)).toEqual([true, false, false, false]);
    });

    it('alerts for each place that throws, also when the messages are equal', async () => {
        const first = new Error('Failed');
        const second = new Error('Failed');
        expect(await claimAll([first, second])).toEqual([true, true]);
    });

    it('alerts again when the window is over', async () => {
        const errors = [1, 2, 3].map(() => failOn('a'));
        expect(await claimAll(errors.slice(0, 2))).toEqual([true, false]);
        jest.advanceTimersByTime(REQUEST_ERROR_ALERT_WINDOW_S * 1000);
        expect(await claimAll(errors.slice(2))).toEqual([true]);
    });

    it('alerts once for one place, whichever query of a Promise.all fails first', async () => {
        const query = async (fails: boolean) => { await null; if (fails) throw new Error('database down'); };
        const page = async (failing: number) => { await Promise.all([0, 1, 2, 3].map((i) => query(i === failing))); };
        const errors = await Promise.all([0, 1, 2, 3].map((i) => page(i).catch((error: unknown) => error)));
        expect((errors[1] as Error).stack).toContain('Promise.all (index 1)');
        expect(await claimAll(errors)).toEqual([true, false, false, false]);
    });

    describe('for a caller that gets a new place for each request', () => {
        /** The frames differ, as with a body that React fails to decode at a different nesting. */
        const errorsFrom = (count: number, start = 0) => Array.from({ length: count }, (_, i) => {
            const error = new Error('bad body');
            error.stack = `Error: bad body\n    at decode${start + i} (/x.js:1:1)`;
            return error;
        });
        const granted = (claims: boolean[]) => claims.filter(Boolean).length;
        beforeEach(() => mockAlert.mockClear());

        it('stops at the ceiling, and tells the team once', async () => {
            expect(granted(await claimAll(errorsFrom(50)))).toBe(MAX_REQUEST_ERROR_ALERTS);
            expect(mockAlert).toHaveBeenCalledTimes(1);
            expect(mockAlert.mock.calls[0][0].title).toBe('🚦 Rate limit reached: request-error-alerts');
        });

        it('leaves the alerts of the other route types', async () => {
            await claimAll(errorsFrom(50));
            expect(await claimAll([failOn('a')], { routeType: 'render', routePath: '/[locale]' })).toEqual([true]);
        });

        it('does not count the repeats of one place', async () => {
            await claimAll(Array.from({ length: 50 }, () => failOn('a')));
            expect(granted(await claimAll(errorsFrom(MAX_REQUEST_ERROR_ALERTS - 1)))).toBe(MAX_REQUEST_ERROR_ALERTS - 1);
        });
    });

    it('tells errors without a stack apart by route', async () => {
        expect(await claimAll(['x', 'y'])).toEqual([true, false]);
        expect(await claimAll(['x'], { ...action, routePath: '/[locale]/about' })).toEqual([true]);
    });
});
