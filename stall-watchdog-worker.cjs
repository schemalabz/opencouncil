// The worker side of stall-watchdog.cjs. It watches the heartbeat of the main
// thread and writes a `[stall]` report when the heartbeat stops.
//
// Output goes through fs.writeSync(1): the console and process.stdout of a worker
// send their text through the main thread, and a stalled main thread never writes it.
//
// At stall time the worker starts no process and allocates as little as it can:
// the buffers, the modules, the delivery targets and their addresses are ready
// from the start.
//
// Rule for every choice here: the watchdog must never harm a healthy server, and
// never turn a situation that would recover into an outage.

const { randomBytes } = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const inspector = require('node:inspector');
const net = require('node:net');
const { totalmem } = require('node:os');
const { performance } = require('node:perf_hooks');
const { workerData } = require('node:worker_threads');
const { logsTarget } = require('./src/lib/utils/logsTarget.cjs');

const { buffer, layout, thresholdMs, thresholdNote, killAfterMs, webhookUrl, processStartMs } = workerData;
const {
    SLOT_COUNT, SLOT_BYTES, HEADER_BYTES, HEARTBEAT, OVERFLOW_IN_FLIGHT, REQUESTS_RECORDED,
    LAST_BEAT_MS, LAST_BEAT_MONO, GAP_START_MONO, GAP_END_MONO, SLOT_START_MS, SLOT_USED, SLOT_TEXT_LENGTH, SLOT_TEXT,
} = layout;

const CHECK_MS = 1000;
// A longer gap between two checks means that the worker itself did not run.
const WATCHDOG_GAP_MS = 3000;
const MAX_CAPTURES = 3;
const CPU_WINDOW_MS = 2000;
// /proc reports thread CPU time in clock ticks. Linux on x86-64 and gVisor use 100 Hz.
const CLOCK_TICKS_HZ = 100;
const PAUSE_TIMEOUT_MS = 5000;
const STACK_FRAMES = 25;
// Debugger.enable cost about 140 MB in the real app. Above this share of the
// memory, the stack step could turn a stall into a kill for memory. The base is
// the one of `memory.rss_percent` in the `[runtime]` samples of telemetry.cjs.
const STACK_MAX_MEMORY_PERCENT = 85;
const DELIVERY_TIMEOUT_MS = 5000;
const ALERT_MAX_CHARS = 600;
// dns.lookup runs on the libuv thread pool, which a stalled process can hold
// busy. The worker looks the hosts up while the process is healthy and connects
// to the last address at stall time.
const DNS_REFRESH_MS = 10 * 60 * 1000;
// After this many, an error of the check loop writes no more lines.
const MAX_ERROR_LINES = 10;
// OpenTelemetry's SeverityNumber.ERROR. The text is lowercase, as in the console
// records of telemetry.cjs: PostHog groups by the text.
const SEVERITY_NUMBER_ERROR = 17;
const SEVERITY_TEXT_ERROR = 'error';
const SCOPE_NAME = 'opencouncil.stall';

const int32 = new Int32Array(buffer);
const float64 = new Float64Array(buffer);
const decoder = new TextDecoder();
// Atomics.wait on a private cell is the sleep: it depends on no timer and on nothing that the main thread shares.
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const readBuffer = Buffer.alloc(64 * 1024);
const pid = process.pid;
const selfTid = readOwnTid();
const totalMemoryBytes = totalmem();

const service = logsTarget();
const instance = service.resourceAttributes['service.instance.id'];
const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
// An endpoint, or the reason that there is none.
const logsTo = token ? destination(service.url, { authorization: `Bearer ${token}` }) : 'NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is not set';
const webhookTo = webhookUrl ? destination(webhookUrl, {}) : null;
const logs = typeof logsTo === 'string' ? null : logsTo;
const webhook = typeof webhookTo === 'string' ? null : webhookTo;
const resource = {
    attributes: Object.entries(service.resourceAttributes).map(([key, value]) => ({ key, value: { stringValue: value } })),
};

// Every duration that leads to a decision comes from the monotonic clock.
// Date.now() gives only the times in lines and records.
let lastCount = Atomics.load(int32, HEARTBEAT);
let lastChangeAt = performance.now();
let lastCheckAt = performance.now();
// Detection waits for one heartbeat after the start: a slow synchronous boot is not a stall.
let armed = false;
let stall = null;
let captures = 0;
// The report of the running capture, or of the last one.
let current = null;
let inFlight = 0;
let errorLines = 0;
// The inspector session of the running stack step, if any.
let openSession = null;

write(
    `watchdog on: threshold ${thresholdMs} ms${thresholdNote ? ` (${thresholdNote})` : ''}, kill after ${killAfterMs ? `${killAfterMs} ms` : 'never'}, ` +
    `logs ${logs ? `to ${logs.url.host}` : `off: ${logsTo}`}, ` +
    `webhook ${webhook ? `to ${webhook.url.host}` : webhookTo ? `off: ${webhookTo}` : 'not set'}`,
);
for (const endpoint of [logs, webhook]) if (endpoint) resolveAddress(endpoint);
// A worker that ends during a capture leaves a cut report: say so. A normal
// shutdown of the app ends the worker too, and needs no line.
process.on('exit', code => {
    if (current?.running) write(`watchdog exited with code ${code} during report ${current.id}`);
});
// The last guard for an error outside the check loop, in a timer or an inspector
// callback. A worker that ends while the main thread is paused would leave it
// paused for good, so the open session is closed first: that resumes the thread.
process.on('uncaughtException', error => {
    try {
        openSession?.disconnect();
    } catch {
        // Already disconnected.
    }
    openSession = null;
    if (errorLines < MAX_ERROR_LINES) {
        errorLines += 1;
        write(`watchdog error: ${oneLine(error)}`);
    }
});
loop();

function loop() {
    if (inFlight === 0) Atomics.wait(sleepCell, 0, 0, CHECK_MS);
    // The error event of a worker reaches the main thread, which does not run
    // during a stall: the worker reports its own errors and goes on.
    try {
        check();
    } catch (error) {
        if (errorLines < MAX_ERROR_LINES) {
            errorLines += 1;
            write(`watchdog error: ${oneLine(error)}`);
        }
        schedule();
    }
}

// The worker returns to its event loop between two checks, so that inspector
// messages and responses can arrive. While a delivery runs, a timer is the sleep:
// Atomics.wait would hold its sockets for a second at each turn.
function schedule() {
    if (inFlight > 0) setTimeout(loop, CHECK_MS);
    else setImmediate(loop);
}

function check() {
    const now = performance.now();
    const gapMs = now - lastCheckAt;
    if (gapMs > WATCHDOG_GAP_MS) {
        write(`the watchdog did not run for ${Math.round(gapMs)} ms`);
        // A frozen container or a starved worker is not a stall of the main thread.
        lastChangeAt += gapMs;
        if (stall) stall.detectedAt += gapMs;
    }
    lastCheckAt = now;

    const count = Atomics.load(int32, HEARTBEAT);
    if (count !== lastCount) {
        lastCount = count;
        lastChangeAt = now;
        armed = true;
        if (stall) reportRecovery();
        refreshAddresses();
    } else if (armed && !stall && now - lastChangeAt >= thresholdMs) {
        stall = { sinceMs: float64[LAST_BEAT_MS], sinceMono: float64[LAST_BEAT_MONO], detectedAt: now, capture: null };
        if (captures < MAX_CAPTURES) {
            captures += 1;
            capture()
                .catch(error => write(`report failed: ${oneLine(error)}`))
                .finally(() => {
                    lastCheckAt = performance.now();
                    schedule();
                });
            return;
        }
        write(`stalled again for ${Date.now() - stall.sinceMs} ms; no report: ${MAX_CAPTURES} reports already written`);
    } else if (stall && killAfterMs > 0 && now - stall.detectedAt >= killAfterMs) {
        reportLine(`killing the process: the main thread did not recover ${Math.round(now - stall.detectedAt)} ms after detection`, stall.capture);
        const kill = () => process.kill(pid, 'SIGKILL');
        if (stall.capture) sendLogs(stall.capture).finally(kill);
        else kill();
        return;
    }
    schedule();
}

/**
 * The duration comes from the heartbeat times of the main thread: the worker does
 * not read the heartbeat during a capture, so its own view can be seconds late.
 */
function reportRecovery() {
    const exact = float64[GAP_START_MONO] === stall.sinceMono;
    const blockedMs = Math.round(exact ? float64[GAP_END_MONO] - stall.sinceMono : Date.now() - stall.sinceMs);
    reportLine(`recovered after ${blockedMs} ms${exact ? '' : ' or less'}`, stall.capture);
    if (stall.capture) void sendLogs(stall.capture);
    stall = null;
}

function refreshAddresses() {
    for (const endpoint of [logs, webhook]) {
        if (endpoint && performance.now() - endpoint.resolvedAt >= DNS_REFRESH_MS) resolveAddress(endpoint);
    }
}

async function capture() {
    current = {
        id: randomBytes(6).toString('hex'),
        sinceMs: stall.sinceMs,
        lines: [],
        sent: 0,
        running: true,
        requests: null,
        overflow: 0,
        rssBytes: null,
    };
    const capturing = current;
    stall.capture = capturing;
    // The steps are in the order of their risk, with a delivery after each group, so
    // that the last line that arrived tells how far the worker came.
    // First what needs only shared memory. A read of /proc is a system call that a
    // broken sandbox may never answer, and the worker cannot give it a time limit.
    step('status', reportDetected);
    step('requests', reportRequests);
    await Promise.all([sendLogs(capturing), sendAlert(capturing)]);
    step('process', reportProcess);
    step('threads', reportThreads);
    // The stack step can crash a broken process: it comes last.
    await sendLogs(capturing);
    const memoryPercent = capturing.rssBytes === null ? null : Math.round((capturing.rssBytes / totalMemoryBytes) * 100);
    // A pause after the recovery would show the next JavaScript that runs, not the stall.
    if (Atomics.load(int32, HEARTBEAT) !== lastCount) {
        reportLine('no stack: the main thread recovered before the stack step');
    } else if (memoryPercent !== null && memoryPercent > STACK_MAX_MEMORY_PERCENT) {
        reportLine(`no stack: memory at ${memoryPercent}% of ${Math.round(totalMemoryBytes / 2 ** 20)} MB`);
    } else {
        await stepAsync('stack', reportMainStack);
    }
    await sendLogs(capturing);
    capturing.running = false;
}

function reportDetected() {
    const now = Date.now();
    reportLine(
        `detected: report ${current.id}, pid ${pid}, main thread blocked ${now - current.sinceMs} ms, ` +
        `uptime ${Math.round((now - processStartMs) / 1000)} s`,
    );
}

function reportProcess() {
    // The line must come also without /proc, for example on macOS: those fields read `?`.
    let status = '';
    try {
        status = readSmall('/proc/self/status');
    } catch {
        // The fields stay `?`.
    }
    let maps = '?';
    try {
        maps = String(countLines('/proc/self/maps'));
    } catch {
        // `?`
    }
    const field = name => status.match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1]?.replace(/\s+/g, ' ') ?? '?';
    const rssKb = Number(status.match(/^VmRSS:\s*(\d+) kB$/m)?.[1]);
    current.rssBytes = Number.isFinite(rssKb) ? rssKb * 1024 : null;
    reportLine(`process: VmRSS ${field('VmRSS')}, VmSize ${field('VmSize')}, threads ${field('Threads')}, maps ${maps}`);
}

function reportRequests() {
    if (Atomics.load(int32, REQUESTS_RECORDED) !== 1) {
        reportLine('requests: not recorded (telemetry is off)');
        return;
    }
    const now = Date.now();
    const rows = [];
    for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
        const base = HEADER_BYTES + slot * SLOT_BYTES;
        if (Atomics.load(int32, (base + SLOT_USED) / 4) !== 1) continue;
        const length = int32[(base + SLOT_TEXT_LENGTH) / 4];
        // TextDecoder cannot read a SharedArrayBuffer view: copy the bytes first.
        readBuffer.set(new Uint8Array(buffer, base + SLOT_TEXT, length));
        rows.push({ ageMs: now - float64[(base + SLOT_START_MS) / 8], text: decoder.decode(readBuffer.subarray(0, length)) });
    }
    rows.sort((a, b) => b.ageMs - a.ageMs);
    for (const row of rows) reportLine(`request: ${row.ageMs} ms ${row.text}`);
    current.requests = rows.length;
    current.overflow = Atomics.load(int32, OVERFLOW_IN_FLIGHT);
    reportLine(`requests in flight: ${rows.length} listed, oldest first; ${current.overflow} more in flight that did not fit the table`);
}

function reportThreads() {
    const before = readThreadTimes();
    const startedAt = performance.now();
    Atomics.wait(sleepCell, 0, 0, CPU_WINDOW_MS);
    const after = readThreadTimes();
    const windowMs = Math.round(performance.now() - startedAt);
    const rows = [];
    const started = [];
    for (const [tid, end] of after) {
        const start = before.get(tid);
        // A thread that started inside the window has no value for the window.
        if (!start) {
            started.push({ tid, name: end.name, state: end.state });
            continue;
        }
        const user = end.user - start.user;
        const system = end.system - start.system;
        if (user + system > 0 || tid === pid) rows.push({ tid, name: end.name, state: end.state, user, system });
    }
    rows.sort((a, b) => b.user + b.system - (a.user + a.system));
    reportLine(`threads: ${after.size} threads; CPU ticks in ${windowMs} ms at ${CLOCK_TICKS_HZ} Hz (${Math.round((windowMs / 1000) * CLOCK_TICKS_HZ)} ticks = one core); idle threads not listed`);
    const role = tid => (tid === pid ? ', main' : tid === selfTid ? ', watchdog' : '');
    for (const row of rows) {
        const text = `${row.tid} (${row.name}${role(row.tid)}) ${row.state} user ${row.user} system ${row.system}`;
        reportLine(`thread ${text}`);
    }
    for (const thread of started) reportLine(`thread ${thread.tid} (${thread.name}${role(thread.tid)}) ${thread.state} new`);
}

function reportMainStack() {
    const capturing = current;
    return new Promise(done => {
        // A session keeps no handle open: without this timer the worker's event loop
        // would end while it waits for the main thread.
        const keepAlive = setInterval(() => {}, CHECK_MS);
        const session = new inspector.Session();
        openSession = session;
        let finished = false;
        // Disconnecting cancels a pending Debugger.enable and Debugger.pause, and
        // resumes a paused main thread: no pause can come after this.
        const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            clearInterval(keepAlive);
            session.removeAllListeners();
            try {
                session.disconnect();
            } catch {
                // Already disconnected.
            }
            openSession = null;
            done();
        };
        const timer = setTimeout(() => {
            // After a watchdog error the session is already closed, and the pause was not given its time.
            if (openSession === session) reportLine(`main thread did not pause: not in JavaScript, or not interruptible (waited ${PAUSE_TIMEOUT_MS} ms)`, capturing);
            else reportLine('no stack: a watchdog error ended the stack step', capturing);
            finish();
        }, PAUSE_TIMEOUT_MS);
        try {
            session.connectToMainThread();
        } catch (error) {
            reportLine(`stack failed: ${oneLine(error)}`, capturing);
            finish();
            return;
        }
        // A call frame names its script by id only. Debugger.enable announces every
        // script that is loaded, before the pause.
        const scriptUrls = new Map();
        session.on('Debugger.scriptParsed', ({ params }) => scriptUrls.set(params.scriptId, params.url));
        session.once('Debugger.paused', message => {
            // The main thread waits for this resume: nothing that can throw comes before it.
            try {
                session.post('Debugger.resume');
            } finally {
                try {
                    const frames = message.params.callFrames;
                    reportLine(`stack of the main thread (${Math.min(frames.length, STACK_FRAMES)} of ${frames.length} frames):`, capturing);
                    for (const frame of frames.slice(0, STACK_FRAMES)) {
                        const url = scriptUrls.get(frame.location.scriptId) || frame.url || `script ${frame.location.scriptId}`;
                        reportLine(`  at ${frame.functionName || '(anonymous)'} (${url}:${frame.location.lineNumber + 1}:${frame.location.columnNumber + 1})`, capturing);
                    }
                } catch (error) {
                    reportLine(`stack failed: ${oneLine(error)}`, capturing);
                } finally {
                    finish();
                }
            }
        });
        session.post('Debugger.enable', error => {
            if (error && !finished) reportLine(`Debugger.enable failed: ${oneLine(error)}`, capturing);
        });
        session.post('Debugger.pause', error => {
            if (error && !finished) reportLine(`Debugger.pause failed: ${oneLine(error)}`, capturing);
        });
    });
}

/** Sends the lines of the report that were not sent yet, one OTLP log record per line. */
async function sendLogs(capture) {
    if (!logs || capture.sent === capture.lines.length) return;
    const lines = capture.lines.slice(capture.sent);
    capture.sent = capture.lines.length;
    const body = JSON.stringify({
        resourceLogs: [{
            resource,
            scopeLogs: [{
                scope: { name: SCOPE_NAME },
                logRecords: lines.map(line => ({
                    timeUnixNano: `${line.ms}000000`,
                    observedTimeUnixNano: `${line.ms}000000`,
                    severityNumber: SEVERITY_NUMBER_ERROR,
                    severityText: SEVERITY_TEXT_ERROR,
                    body: { stringValue: line.text },
                    attributes: [{ key: 'stall.report_id', value: { stringValue: capture.id } }],
                })),
            }],
        }],
    });
    write(`logs: ${lines.length} records of report ${capture.id}: ${await post(logs, body)}`);
}

async function sendAlert(capture) {
    if (!webhook) return;
    const requests = capture.requests === null
        ? 'not recorded'
        : `${capture.requests}${capture.overflow ? ` (+${capture.overflow} not listed)` : ''}`;
    const text =
        `[stall] ${instance} (${service.serviceName}, ${service.deploymentEnv}, pid ${pid}): main thread blocked since ` +
        `${new Date(capture.sinceMs).toISOString()}. Requests in flight: ${requests}. ` +
        `Full report in the logs: lines that start with [stall], stall.report_id ${capture.id}.`;
    const content = text.length > ALERT_MAX_CHARS ? `${text.slice(0, ALERT_MAX_CHARS - 1)}…` : text;
    write(`alert: ${await post(webhook, JSON.stringify({ content }))}`);
}

/** An endpoint, or a string that says why the URL cannot be one. Never throws. */
function destination(href, headers) {
    let url;
    try {
        url = new URL(href);
    } catch {
        return 'the URL is not valid';
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return `${url.protocol} is not https: or http:`;
    const name = url.hostname.replace(/^\[|\]$/g, '');
    // The path of a webhook URL and the token header are secrets: clear text only
    // to this machine, which is what a test receiver uses.
    const loopback = name === 'localhost' || name === '::1' || /^127\.\d+\.\d+\.\d+$/.test(name);
    if (url.protocol === 'http:' && !loopback) return 'http: is accepted for a loopback address only';
    const client = url.protocol === 'https:' ? https : http;
    return { url, name, headers, client, literal: net.isIP(name) !== 0, address: null, family: 0, resolvedAt: -Infinity };
}

function resolveAddress(endpoint) {
    endpoint.resolvedAt = performance.now();
    if (endpoint.literal) return;
    dns.lookup(endpoint.name, (error, address, family) => {
        if (error) return;
        endpoint.address = address;
        endpoint.family = family;
    });
}

/** One POST. Resolves with a line that says what happened; never rejects. */
function post(endpoint, body) {
    inFlight += 1;
    const via = endpoint.literal ? '' : endpoint.address ? ` via cached ${endpoint.address}` : ' by name: no cached address';
    const options = {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...endpoint.headers },
    };
    // The URL keeps the name, so TLS checks the certificate for the name and Host
    // carries it; only the connection goes to the cached address.
    if (!endpoint.literal && endpoint.address) {
        const { address, family } = endpoint;
        options.lookup = (_name, lookupOptions, callback) =>
            lookupOptions.all ? callback(null, [{ address, family }]) : callback(null, address, family);
    }
    return new Promise(resolve => {
        let finished = false;
        let timer = null;
        const finish = result => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            inFlight -= 1;
            resolve(result);
        };
        let request;
        try {
            // Throws at once on a header value that is not valid, for example a token with a newline.
            request = endpoint.client.request(endpoint.url, options, response => {
                response.resume();
                response.on('end', () => finish(`status ${response.statusCode} from ${endpoint.url.host}${via}`));
            });
        } catch (error) {
            finish(`failed for ${endpoint.url.host}${via}: ${oneLine(error)}`);
            return;
        }
        // The whole request, the name lookup included: a socket timeout starts only once there is a socket.
        timer = setTimeout(() => request.destroy(new Error(`no answer in ${DELIVERY_TIMEOUT_MS} ms`)), DELIVERY_TIMEOUT_MS);
        request.on('error', error => finish(`failed for ${endpoint.url.host}${via}: ${oneLine(error)}`));
        request.end(body);
    });
}

function readThreadTimes() {
    const times = new Map();
    for (const entry of fs.readdirSync('/proc/self/task')) {
        let stat;
        try {
            stat = readSmall(`/proc/self/task/${entry}/stat`);
        } catch {
            // The thread ended between the listing and the read.
            continue;
        }
        // The name can hold spaces and parentheses: it ends at the last ')'.
        const open = stat.indexOf('(');
        const close = stat.lastIndexOf(')');
        const fields = stat.slice(close + 2).split(' ');
        times.set(Number(entry), { name: stat.slice(open + 1, close), state: fields[0], user: Number(fields[11]), system: Number(fields[12]) });
    }
    return times;
}

function readOwnTid() {
    try {
        return Number(fs.readlinkSync('/proc/thread-self').split('/').pop());
    } catch {
        return -1;
    }
}

function readSmall(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const length = fs.readSync(fd, readBuffer, 0, readBuffer.length, null);
        return readBuffer.toString('utf8', 0, length);
    } finally {
        fs.closeSync(fd);
    }
}

function countLines(file) {
    const fd = fs.openSync(file, 'r');
    try {
        let lines = 0;
        let length;
        while ((length = fs.readSync(fd, readBuffer, 0, readBuffer.length, null)) > 0) {
            for (let i = 0; i < length; i += 1) if (readBuffer[i] === 10) lines += 1;
        }
        return lines;
    } finally {
        fs.closeSync(fd);
    }
}

function step(name, run) {
    try {
        run();
    } catch (error) {
        reportLine(`${name} failed: ${oneLine(error)}`);
    }
}

async function stepAsync(name, run) {
    try {
        await run();
    } catch (error) {
        reportLine(`${name} failed: ${oneLine(error)}`);
    }
}

/** A line of the report: to stdout, and kept for the logs endpoint. */
function reportLine(line, capture = current) {
    const text = write(line);
    capture?.lines.push({ ms: Date.now(), text });
}

/** A line to stdout only. */
function write(line) {
    // One report line is one output line: no control character can start a new one.
    const text = `[stall] ${line.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')}`;
    const bytes = Buffer.from(`${text}\n`);
    let offset = 0;
    // stdout can be a non-blocking pipe: a full pipe answers EAGAIN until the reader catches up.
    for (let attempt = 0; offset < bytes.length && attempt < 100; attempt += 1) {
        try {
            offset += fs.writeSync(1, bytes, offset);
        } catch (error) {
            if (error?.code !== 'EAGAIN') break;
            Atomics.wait(sleepCell, 0, 0, 10);
        }
    }
    return text;
}

function oneLine(error) {
    return String(error?.message ?? error).replace(/\s+/g, ' ');
}
