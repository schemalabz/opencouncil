/** @jest-environment node */
jest.mock('@/env.mjs', () => ({ env: {} }));
// No Valkey here, so the window is the one in the process.
jest.mock('@/lib/cache/valkey', () => ({ cacheAcquire: async () => 'unavailable' }));

import * as z from 'zod';
import { claimRequestErrorAlert, REQUEST_ERROR_ALERT_WINDOW_S } from '@/lib/requestErrorAlert';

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

    it('tells errors without a stack apart by route', async () => {
        expect(await claimAll(['x', 'y'])).toEqual([true, false]);
        expect(await claimAll(['x'], { ...action, routePath: '/[locale]/about' })).toEqual([true]);
    });
});
