/** @jest-environment node */
import { cacheDelete, cacheIncrWindow, DELETE_DEADLINE_MS, disconnectCache, INCR_WINDOW_DEADLINE_MS, INCR_WINDOW_PAUSE_MS } from '../valkey';

const mockConnect = jest.fn();
const mockEval = jest.fn();
const mockDel = jest.fn();
const fakeClient = {
    isReady: false,
    on: jest.fn(),
    connect: (...args: unknown[]) => mockConnect(...args),
    eval: (...args: unknown[]) => mockEval(...args),
    del: (...args: unknown[]) => mockDel(...args),
    disconnect: jest.fn().mockResolvedValue(undefined),
    quit: jest.fn().mockResolvedValue(undefined),
};
jest.mock('redis', () => ({ createClient: () => fakeClient }));
jest.mock('@/env.mjs', () => ({ env: { CACHE_URL: 'redis://127.0.0.1:6379' } }));

const never = () => new Promise<never>(() => {});

beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockConnect.mockReset();
    mockEval.mockReset();
    mockDel.mockReset();
    fakeClient.isReady = false;
});
afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await disconnectCache();
});

describe('cacheIncrWindow deadline', () => {
    it('counts when Valkey answers in time', async () => {
        mockConnect.mockImplementation(async () => {
            fakeClient.isReady = true;
        });
        mockEval.mockResolvedValue([3, 900]);
        await expect(cacheIncrWindow('k', 1000)).resolves.toEqual({ count: 3, resetInMs: 900 });
    });

    it('is unavailable when Valkey accepts the connection and never replies', async () => {
        mockConnect.mockImplementation(async () => {
            fakeClient.isReady = true;
        });
        mockEval.mockImplementation(never);
        const counted = cacheIncrWindow('k', 1000);
        await jest.advanceTimersByTimeAsync(INCR_WINDOW_DEADLINE_MS);
        await expect(counted).resolves.toBe('unavailable');
    });

    it('is unavailable when the connection never completes', async () => {
        mockConnect.mockImplementation(never);
        const counted = cacheIncrWindow('k', 1000);
        await jest.advanceTimersByTimeAsync(INCR_WINDOW_DEADLINE_MS);
        await expect(counted).resolves.toBe('unavailable');
        expect(mockEval).not.toHaveBeenCalled();
    });

    // One request counts several keys. Each of them must not wait the whole deadline.
    it('does not wait for Valkey again right after a count ran into the deadline', async () => {
        mockConnect.mockImplementation(async () => {
            fakeClient.isReady = true;
        });
        mockEval.mockImplementation(never);
        const first = cacheIncrWindow('k', 1000);
        await jest.advanceTimersByTimeAsync(INCR_WINDOW_DEADLINE_MS);
        await expect(first).resolves.toBe('unavailable');

        await expect(cacheIncrWindow('other', 1000)).resolves.toBe('unavailable');
        expect(mockEval).toHaveBeenCalledTimes(1);
    });

    it('asks Valkey again when the pause ends', async () => {
        mockConnect.mockImplementation(async () => {
            fakeClient.isReady = true;
        });
        mockEval.mockImplementation(never);
        const first = cacheIncrWindow('k', 1000);
        await jest.advanceTimersByTimeAsync(INCR_WINDOW_DEADLINE_MS);
        await first;

        await jest.advanceTimersByTimeAsync(INCR_WINDOW_PAUSE_MS);
        mockEval.mockResolvedValue([1, 1000]);
        await expect(cacheIncrWindow('k', 1000)).resolves.toEqual({ count: 1, resetInMs: 1000 });
    });
});

describe('cacheDelete deadline', () => {
    it('deletes when Valkey answers in time', async () => {
        mockConnect.mockImplementation(async () => {
            fakeClient.isReady = true;
        });
        mockDel.mockResolvedValue(1);
        await expect(cacheDelete('k')).resolves.toBeUndefined();
        expect(mockDel).toHaveBeenCalledWith('k');
    });

    it('returns when Valkey accepts the connection and never replies', async () => {
        mockConnect.mockImplementation(async () => {
            fakeClient.isReady = true;
        });
        mockDel.mockImplementation(never);
        const deleted = cacheDelete('k');
        await jest.advanceTimersByTimeAsync(DELETE_DEADLINE_MS);
        await expect(deleted).resolves.toBeUndefined();
    });

    it('returns when the connection never completes', async () => {
        mockConnect.mockImplementation(never);
        const deleted = cacheDelete('k');
        await jest.advanceTimersByTimeAsync(DELETE_DEADLINE_MS);
        await expect(deleted).resolves.toBeUndefined();
        expect(mockDel).not.toHaveBeenCalled();
    });
});
