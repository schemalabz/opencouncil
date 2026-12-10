import { createClient } from 'redis';
import { env } from '@/env.mjs';
import { withinDeadline } from '@/lib/utils/withinDeadline';

/**
 * Shared Valkey/Redis client for application-level caching and dedup markers.
 *
 * Mirrors the singleton + connection handling used by the Next.js cache handler
 * (cache-handler.mjs) and the cache-stats route. When CACHE_URL is unset (dev /
 * single-instance), every helper degrades gracefully: reads return null and
 * writes no-op, so callers don't need their own guards. cacheAcquire is the
 * one exception, and says so.
 */

// Module-level singleton — reused across requests, avoids connect/disconnect overhead.
let client: ReturnType<typeof createClient> | null = null;
let connectingPromise: Promise<ReturnType<typeof createClient> | null> | null = null;

async function getClient(): Promise<ReturnType<typeof createClient> | null> {
    if (client?.isReady) return client;
    // Deduplicate concurrent connect attempts.
    if (connectingPromise) return connectingPromise;

    const cacheUrl = env.CACHE_URL;
    if (!cacheUrl) return null;

    connectingPromise = (async () => {
        // Disconnect stale client before replacing (prevents leaked reconnection timers).
        if (client) {
            client.disconnect().catch(() => {});
        }
        // The `redis` npm package uses rediss:// for TLS; DO Valkey uses valkeys://.
        const normalizedUrl = cacheUrl.replace(/^valkeys:\/\//, 'rediss://');
        // pingInterval keeps the TCP connection warm against DO Valkey's ~300s idle
        // timeout — same reasoning as cache-handler.mjs.
        client = createClient({ url: normalizedUrl, pingInterval: 60_000 });
        client.on('error', (error) => {
            console.error('[valkey] client error:', error.message);
        });
        await client.connect();
        return client;
    })();

    try {
        return await connectingPromise;
    } catch (error) {
        // Reset on connect failure so the next call retries instead of reusing a dead client.
        console.error('[valkey] connect failed:', error instanceof Error ? error.message : error);
        if (client && !client.isReady) {
            client.disconnect().catch(() => {});
        }
        client = null;
        return null;
    } finally {
        connectingPromise = null;
    }
}

/**
 * Read and JSON-parse a cached value. Returns null when CACHE_URL is unset, the
 * key is missing, or anything fails (cache is best-effort, never a hard dependency).
 */
export async function cacheGetJSON<T>(key: string): Promise<T | null> {
    try {
        const redis = await getClient();
        if (!redis) return null;
        const raw = await redis.get(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch (error) {
        console.error(`[valkey] get failed for ${key}:`, error instanceof Error ? error.message : error);
        return null;
    }
}

/**
 * JSON-serialize and store a value with a TTL (seconds). No-ops when CACHE_URL is
 * unset or on any failure. Returns true when the write landed.
 */
export async function cacheSetJSON(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
    try {
        const redis = await getClient();
        if (!redis) return false;
        await redis.set(key, JSON.stringify(value), { EX: ttlSeconds });
        return true;
    } catch (error) {
        console.error(`[valkey] set failed for ${key}:`, error instanceof Error ? error.message : error);
        return false;
    }
}

/**
 * Whether a key exists. Returns false when CACHE_URL is unset or on failure.
 * Used for one-shot dedup markers (e.g. "did we already alert about this?").
 */
export async function cacheHas(key: string): Promise<boolean> {
    try {
        const redis = await getClient();
        if (!redis) return false;
        return (await redis.exists(key)) === 1;
    } catch (error) {
        console.error(`[valkey] exists failed for ${key}:`, error instanceof Error ? error.message : error);
        return false;
    }
}

/** Whether markers can be held at all: CACHE_URL names a Valkey. */
export function isCacheConfigured(): boolean {
    return Boolean(env.CACHE_URL);
}

export type CacheClaim =
    | 'acquired'
    /** another holder has the marker */
    | 'held'
    /** no marker could be set: CACHE_URL is unset, or the command failed */
    | 'unavailable';

/**
 * Set a marker only when it is absent (SET NX EX): a claim on a piece of work
 * that other containers must not repeat. cacheDelete releases it, or the TTL
 * does if the holder dies first. 'unavailable' means nothing holds a marker:
 * the caller decides whether its own process-local guard is enough for the
 * work, or whether the work must wait for Valkey.
 */
export async function cacheAcquire(key: string, ttlSeconds: number): Promise<CacheClaim> {
    try {
        const redis = await getClient();
        if (!redis) return 'unavailable';
        return (await redis.set(key, '1', { NX: true, EX: ttlSeconds })) === 'OK' ? 'acquired' : 'held';
    } catch (error) {
        console.error(`[valkey] acquire failed for ${key}:`, error instanceof Error ? error.message : error);
        return 'unavailable';
    }
}

export type CacheWindow =
    /** the hits this key took inside its window, this one included, and when the window ends */
    | { count: number; resetInMs: number }
    /** nothing was counted: CACHE_URL is unset, or the command failed */
    | 'unavailable';

// INCR, then PEXPIRE on the first hit, as one script: a crash between the two
// commands cannot leave a counter that never expires. A key found without a
// TTL (a script that was cut short before this fix, or a manual SET) gets one.
const INCR_WINDOW_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if count == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/**
 * How long a rate-limit count may take, connect included. A sign-in waits
 * for the count before its email goes out, so a Valkey that accepts the
 * connection and then stops replying must not hold the sign-in: past this
 * deadline the hit is 'unavailable' and the limiter lets it through. The
 * client itself queues commands while it reconnects and never times one out.
 */
export const INCR_WINDOW_DEADLINE_MS = 1000;

/**
 * After a count ran into the deadline, the next counts do not wait for
 * Valkey for this long: they are 'unavailable' at once. One request counts
 * several keys, and without the pause each key waits its own deadline for as
 * long as Valkey is down.
 */
export const INCR_WINDOW_PAUSE_MS = 5000;
let incrPausedUntil = 0;

/**
 * Count a hit against a key that expires windowMs after its first hit: a
 * fixed window, so the count resets when the key does, not one hit at a
 * time. Every container shares the count. The rate limiter
 * (src/lib/rate-limit) is built on it. Answers within
 * INCR_WINDOW_DEADLINE_MS, with 'unavailable' when Valkey does not, and
 * then does not ask Valkey again for INCR_WINDOW_PAUSE_MS.
 */
export async function cacheIncrWindow(key: string, windowMs: number): Promise<CacheWindow> {
    if (Date.now() < incrPausedUntil) return 'unavailable';
    const result = await withinDeadline(incrWindow(key, windowMs), INCR_WINDOW_DEADLINE_MS);
    if (result !== 'timeout') return result;
    incrPausedUntil = Date.now() + INCR_WINDOW_PAUSE_MS;
    console.error(`[valkey] incr timed out for ${key} after ${INCR_WINDOW_DEADLINE_MS} ms`);
    return 'unavailable';
}

async function incrWindow(key: string, windowMs: number): Promise<CacheWindow> {
    try {
        const redis = await getClient();
        if (!redis) return 'unavailable';
        const reply = await redis.eval(INCR_WINDOW_SCRIPT, { keys: [key], arguments: [String(windowMs)] });
        if (!Array.isArray(reply) || reply.length !== 2) {
            throw new Error(`unexpected reply ${JSON.stringify(reply)}`);
        }
        return { count: Number(reply[0]), resetInMs: Number(reply[1]) };
    } catch (error) {
        console.error(`[valkey] incr failed for ${key}:`, error instanceof Error ? error.message : error);
        return 'unavailable';
    }
}

/**
 * How long a delete may take, connect included. Callers await the delete on
 * their normal path (the livestream poller between meetings, the subject
 * image generator after a store), so a Valkey that stops replying must not
 * hold them. A key left behind expires with its TTL.
 */
export const DELETE_DEADLINE_MS = 1000;

/** Remove a key. No-ops when CACHE_URL is unset, on failure, or past DELETE_DEADLINE_MS. */
export async function cacheDelete(key: string): Promise<void> {
    const result = await withinDeadline(deleteKey(key), DELETE_DEADLINE_MS);
    if (result === 'timeout') {
        console.error(`[valkey] del timed out for ${key} after ${DELETE_DEADLINE_MS} ms`);
    }
}

async function deleteKey(key: string): Promise<void> {
    try {
        const redis = await getClient();
        if (!redis) return;
        await redis.del(key);
    } catch (error) {
        console.error(`[valkey] del failed for ${key}:`, error instanceof Error ? error.message : error);
    }
}

/**
 * Close the shared client and clear the singleton.
 *
 * The server never calls this — the connection is meant to live as long as the
 * process. It exists so tests can release the socket; without it an open
 * handle keeps the runner alive after the suite finishes.
 */
export async function disconnectCache(): Promise<void> {
    const existing = client;
    client = null;
    connectingPromise = null;
    incrPausedUntil = 0;
    if (existing) await existing.quit().catch(() => existing.disconnect());
}
