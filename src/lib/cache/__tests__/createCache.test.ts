/** @jest-environment node */
// The cache of Next is replaced by a pass-through: these cases are about what createCache adds around it.
const mockUnstableCache = jest.fn((fn: () => Promise<unknown>) => fn);
jest.mock('next/cache', () => ({
    unstable_cache: (...args: unknown[]) => mockUnstableCache(...(args as [() => Promise<unknown>])),
    revalidateTag: jest.fn(),
}));
jest.mock('@/env.mjs', () => ({ env: {} }));

import { createCache } from '../index';

class Expected extends Error { }
const isExpected = (error: unknown) => error instanceof Expected;

let errors: jest.SpyInstance;
beforeEach(() => {
    mockUnstableCache.mockClear();
    errors = jest.spyOn(console, 'error').mockImplementation(() => { });
    jest.spyOn(console, 'log').mockImplementation(() => { });
});
afterEach(() => jest.restoreAllMocks());

describe('createCache', () => {
    it('logs a throw of the cached function and passes it on', async () => {
        const failure = new Error('the lookup failed');

        await expect(createCache(async () => { throw failure; }, ['a', 'b'])()).rejects.toBe(failure);
        expect(errors).toHaveBeenCalledWith('  ERR  [a:b]', failure);
    });

    // A spent budget throws so that the refusal is not kept. It is normal
    // under load, and a line for each would bury the log.
    it('passes an expected throw on without an error line', async () => {
        const refusal = new Expected('the budget is spent');

        await expect(createCache(async () => { throw refusal; }, ['a'], { expected: isExpected })()).rejects.toBe(refusal);
        expect(errors).not.toHaveBeenCalled();
    });

    it('still logs a throw that is not the expected kind', async () => {
        await expect(createCache(async () => { throw new Error('other'); }, ['a'], { expected: isExpected })()).rejects.toThrow('other');
        expect(errors).toHaveBeenCalledTimes(1);
    });

    it('gives the cache of Next the tags and the lifetime, and nothing else', async () => {
        await createCache(async () => 1, ['a'], { tags: ['t'], revalidate: 60, expected: isExpected, logKey: 'a-cache' })();

        expect(mockUnstableCache.mock.calls[0].slice(1)).toEqual([['a'], { tags: ['t'], revalidate: 60 }]);
    });

    // A key can hold a value that a reader wrote. The log then names the cache by another name.
    it('names the cache in the log by its log key, when it has one', async () => {
        const failure = new Error('the lookup failed');

        await expect(createCache(async () => { throw failure; }, ['search', 'the words of a reader'], { logKey: 'search' })()).rejects.toBe(failure);
        expect(errors).toHaveBeenCalledWith('  ERR  [search]', failure);
    });
});
