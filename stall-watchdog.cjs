// A watchdog for a stalled main thread. A worker thread (stall-watchdog-worker.cjs)
// watches a heartbeat that the main thread writes into shared memory. When the
// heartbeat stops, the worker writes a `[stall]` report: the requests in flight,
// the CPU time of each thread, and the JavaScript stack of the main thread. It
// writes the report to stdout, sends it to the logs endpoint of telemetry.cjs, and
// sends a short alert to DISCORD_WEBHOOK_URL_INFRA, or to DISCORD_WEBHOOK_URL
// without it.
//
// `telemetry.cjs` starts it on the main thread. It is off unless STALL_WATCHDOG=1.

const path = require('node:path');
const { performance } = require('node:perf_hooks');

const HEARTBEAT_MS = 250;
// In 6 days of production `[runtime]` samples (about 2,850), the longest event
// loop delay was 3.5 s, and a typical maximum was 0.6 to 0.8 s.
const DEFAULT_THRESHOLD_MS = 10_000;
// Below this, a garbage collection or a slow request handler would count as a stall.
const MIN_THRESHOLD_MS = 1000;
// A gap between two heartbeats longer than this is kept, so that the worker can
// give the exact duration of a block that ended.
const LONG_GAP_MS = 4 * HEARTBEAT_MS;
// A full table keeps the oldest requests and only counts the rest, so the table
// is several times larger than the highest number of requests in flight that
// production showed (42).
const SLOT_COUNT = 256;
const SLOT_BYTES = 256;
const HEADER_BYTES = 64;

// Header cells. Int32Array indexes 0 and 1 share bytes 0-7 with Float64Array index 0,
// which is not used.
const HEARTBEAT = 0;
// The number of requests in flight that did not fit the table.
const OVERFLOW_IN_FLIGHT = 1;
// Float64Array indexes: the time of the last heartbeat (Date.now), the same on
// the monotonic clock of the main thread, and the monotonic times of the last
// heartbeat before the last long gap and of the first one after it.
const LAST_BEAT_MS = 1;
const LAST_BEAT_MONO = 2;
const GAP_START_MONO = 3;
const GAP_END_MONO = 4;
// Int32Array index 10 (byte 40): 1 once telemetry.cjs records the requests.
const REQUESTS_RECORDED = 10;

// Slot fields, as byte offsets in a slot.
const SLOT_START_MS = 0;
const SLOT_USED = 8;
const SLOT_TEXT_LENGTH = 12;
const SLOT_TEXT = 16;
const SLOT_TEXT_BYTES = SLOT_BYTES - SLOT_TEXT;

const layout = {
    SLOT_COUNT, SLOT_BYTES, HEADER_BYTES, HEARTBEAT, OVERFLOW_IN_FLIGHT, REQUESTS_RECORDED,
    LAST_BEAT_MS, LAST_BEAT_MONO, GAP_START_MONO, GAP_END_MONO, SLOT_START_MS, SLOT_USED, SLOT_TEXT_LENGTH, SLOT_TEXT,
};

let table = null;

/**
 * Starts the watchdog when STALL_WATCHDOG=1, with STALL_WATCHDOG_THRESHOLD_MS,
 * STALL_WATCHDOG_KILL_AFTER_MS, and the webhook of the `infra` alerts
 * (src/lib/discord-core.ts): DISCORD_WEBHOOK_URL_INFRA, else DISCORD_WEBHOOK_URL. The full report
 * goes to the logs endpoint of telemetry.cjs when NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
 * is set.
 *
 * Never throws: the watchdog must not stop the app.
 */
function startStallWatchdog() {
    if (process.env.STALL_WATCHDOG !== '1' || table) return false;
    try {
        const { isMainThread, Worker } = require('node:worker_threads');
        if (!isMainThread) return false;
        const { thresholdMs, thresholdNote } = readThreshold();
        const killAfterMs = Math.max(0, Number(process.env.STALL_WATCHDOG_KILL_AFTER_MS) || 0);
        const webhookUrl = process.env.DISCORD_WEBHOOK_URL_INFRA || process.env.DISCORD_WEBHOOK_URL || undefined;

        const buffer = new SharedArrayBuffer(HEADER_BYTES + SLOT_COUNT * SLOT_BYTES);
        const int32 = new Int32Array(buffer);
        const float64 = new Float64Array(buffer);
        const slotText = [];
        for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
            slotText.push(new Uint8Array(buffer, HEADER_BYTES + slot * SLOT_BYTES + SLOT_TEXT, SLOT_TEXT_BYTES));
        }
        const freeSlots = new Int32Array(SLOT_COUNT);
        for (let slot = 0; slot < SLOT_COUNT; slot += 1) freeSlots[slot] = SLOT_COUNT - 1 - slot;

        const beat = () => {
            const mono = performance.now();
            if (mono - float64[LAST_BEAT_MONO] > LONG_GAP_MS) {
                float64[GAP_START_MONO] = float64[LAST_BEAT_MONO];
                float64[GAP_END_MONO] = mono;
            }
            float64[LAST_BEAT_MONO] = mono;
            float64[LAST_BEAT_MS] = Date.now();
            Atomics.add(int32, HEARTBEAT, 1);
        };
        float64[LAST_BEAT_MONO] = performance.now();
        beat();

        const worker = new Worker(path.join(__dirname, 'stall-watchdog-worker.cjs'), {
            workerData: { buffer, layout, thresholdMs, thresholdNote, killAfterMs, webhookUrl, processStartMs: Date.now() - process.uptime() * 1000 },
            name: 'stall-watchdog',
        });
        worker.unref();
        worker.on('error', error => process.stderr.write(`[stall] watchdog stopped: ${error?.stack ?? error}\n`));
        setInterval(beat, HEARTBEAT_MS).unref();

        table = {
            int32,
            float64,
            slotText,
            freeSlots,
            freeCount: SLOT_COUNT,
            slotById: new Map(),
            overflowIds: new Set(),
            encoder: new TextEncoder(),
        };
        return true;
    } catch (error) {
        process.stderr.write(`[stall] watchdog off: ${error?.stack ?? error}\n`);
        return false;
    }
}

/** Returns the threshold, and a note for the start line when the configured value was not used. */
function readThreshold() {
    const configured = process.env.STALL_WATCHDOG_THRESHOLD_MS;
    if (configured === undefined || configured === '') return { thresholdMs: DEFAULT_THRESHOLD_MS, thresholdNote: '' };
    const value = Number(configured);
    if (!Number.isFinite(value)) {
        return { thresholdMs: DEFAULT_THRESHOLD_MS, thresholdNote: `STALL_WATCHDOG_THRESHOLD_MS=${configured} is not a number: the default applies` };
    }
    if (value < MIN_THRESHOLD_MS) {
        return { thresholdMs: MIN_THRESHOLD_MS, thresholdNote: `STALL_WATCHDOG_THRESHOLD_MS=${configured} is below the minimum of ${MIN_THRESHOLD_MS} ms` };
    }
    return { thresholdMs: value, thresholdNote: '' };
}

/** telemetry.cjs calls this when it installs the request hooks, so that a report can say that requests are recorded. */
function requestsRecorded() {
    if (table) Atomics.store(table.int32, REQUESTS_RECORDED, 1);
}

/**
 * Records a request in the table that the report lists. `path` must already be
 * safe for the log. A request that does not fit the table is only counted.
 */
function requestStarted(id, method, path) {
    if (!table) return;
    if (table.freeCount === 0) {
        table.overflowIds.add(id);
        Atomics.store(table.int32, OVERFLOW_IN_FLIGHT, table.overflowIds.size);
        return;
    }
    table.freeCount -= 1;
    const slot = table.freeSlots[table.freeCount];
    const base = HEADER_BYTES + slot * SLOT_BYTES;
    const { written } = table.encoder.encodeInto(`${method} ${path}`, table.slotText[slot]);
    table.int32[(base + SLOT_TEXT_LENGTH) / 4] = written;
    table.float64[(base + SLOT_START_MS) / 8] = Date.now();
    Atomics.store(table.int32, (base + SLOT_USED) / 4, 1);
    table.slotById.set(id, slot);
}

function requestEnded(id) {
    if (!table) return;
    if (table.overflowIds.delete(id)) {
        Atomics.store(table.int32, OVERFLOW_IN_FLIGHT, table.overflowIds.size);
        return;
    }
    const slot = table.slotById.get(id);
    if (slot === undefined) return;
    table.slotById.delete(id);
    Atomics.store(table.int32, (HEADER_BYTES + slot * SLOT_BYTES + SLOT_USED) / 4, 0);
    table.freeSlots[table.freeCount] = slot;
    table.freeCount += 1;
}

module.exports = { startStallWatchdog, requestsRecorded, requestStarted, requestEnded };
