/** @jest-environment node */
// The cache of Next is replaced by a pass-through: these cases are about what createCache adds around it.
const mockUnstableCache = jest.fn((fn: () => Promise<unknown>, ..._rest: unknown[]) => fn);
jest.mock('next/cache', () => ({
    unstable_cache: (...args: unknown[]) => mockUnstableCache(...(args as [() => Promise<unknown>, ...unknown[]])),
    revalidateTag: jest.fn(),
}));

import { createCache } from '../index';

class Expected extends Error { }
const isExpected = (error: unknown) => error instanceof Expected;

const originalSecret = process.env.NEXTAUTH_SECRET;
let errors: jest.SpyInstance;
beforeEach(() => {
    process.env.NEXTAUTH_SECRET = 'test-secret';
    mockUnstableCache.mockClear();
    errors = jest.spyOn(console, 'error').mockImplementation(() => { });
    jest.spyOn(console, 'log').mockImplementation(() => { });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
    if (originalSecret === undefined) delete process.env.NEXTAUTH_SECRET;
    else process.env.NEXTAUTH_SECRET = originalSecret;
});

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

        expect(mockUnstableCache.mock.calls[0][2]).toEqual({ tags: ['t'], revalidate: 60 });
    });

    it('gives the cache of Next the key parts as they are, without a log key', async () => {
        await createCache(async () => 1, ['a', 'b'])();

        expect(mockUnstableCache.mock.calls[0][1]).toEqual(['a', 'b']);
    });

    // A key can hold a value that a reader wrote. The log then names the cache by another name.
    it('names the cache in the log by its log key, when it has one', async () => {
        const failure = new Error('the lookup failed');

        await expect(createCache(async () => { throw failure; }, ['search', 'the words of a reader'], { logKey: 'search' })()).rejects.toBe(failure);
        expect(errors).toHaveBeenCalledWith('  ERR  [search]', failure);
    });

    // Next prints the key that it gets when the refresh of a stale entry throws.
    describe('the key that Next gets for a cache with a log key', () => {
        const nextKey = async (keyParts: string[], logKey = 'search') => {
            mockUnstableCache.mockClear();
            await createCache(async () => 1, keyParts, { logKey })();
            return mockUnstableCache.mock.calls[0][1];
        };

        it('names the cache and holds no part of the private key', async () => {
            expect(await nextKey(['search', 'the words of a reader'])).toEqual(['search', expect.stringMatching(/^[0-9a-f]{64}$/)]);
        });

        it('is the same for the same key parts, and different for others', async () => {
            const key = await nextKey(['search', 'a', 'b']);

            expect(await nextKey(['search', 'a', 'b'])).toEqual(key);
            expect(await nextKey(['search', 'a', 'c'])).not.toEqual(key);
            expect(await nextKey(['search', 'a,b'])).not.toEqual(key);
        });

        // A plain hash of a guessed place name would match the line in the log.
        it('depends on the secret', async () => {
            const key = await nextKey(['search', 'a']);
            process.env.NEXTAUTH_SECRET = 'another-secret';

            expect(await nextKey(['search', 'a'])).not.toEqual(key);
        });
    });
});
