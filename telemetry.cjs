// Sends the server's logs to PostHog Logs over OpenTelemetry: every console
// call, and one record per incoming request. docs/infrastructure.md, "Logs",
// describes the records, the safeguards and the PostHog settings.
//
// `production:start`, and the Notis `start` script, load this file with
// `node --require`, before Next. The
// HTTP instrumentation has to patch `http` before Next creates its server, and
// Next creates it before it runs src/instrumentation.ts, so the setup cannot
// live there. Without NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN it loads nothing else.

const { isMainThread } = require('node:worker_threads');

const PATH = 'opencouncil.path';
// Probed every few seconds: a record only when the check fails.
const HEALTH_PATH = '/api/health';
const ABORTED = 'opencouncil.aborted';
// PostHog rejects a request over 2 MB, before and after gzip, and drops the whole batch.
// The limits below bound one record to about 35 KB as JSON, so a batch of 50 stays
// under it: a body of at most MAX_BODY_BYTES once JSON-escaped, and attribute
// values of at most MAX_ATTRIBUTE_CHARS characters (a path and a user agent come
// from the client).
const MAX_BODY_BYTES = 16_000;
const MAX_ATTRIBUTE_CHARS = 1_024;
const MAX_BATCH_RECORDS = 50;
const FLUSH_TIMEOUT_MS = 2_000;
// How often an instance records its memory, garbage collection, event loop and CPU.
// The variable exists for the test.
const RUNTIME_SAMPLE_MS = Number(process.env.TELEMETRY_RUNTIME_SAMPLE_MS) || 5 * 60 * 1000;
// A sample is a warning from this share of the instance memory up.
const RUNTIME_WARN_MEMORY_PERCENT = 85;
// PostHog stores it in the `event_name` column: queries select the samples by it, not by the body.
const RUNTIME_EVENT_NAME = 'process.runtime.sample';
const MB = 2 ** 20;

// `--require` also reaches worker threads. Only the main thread sends telemetry.
if (isMainThread) {
    // The browser's project token. This file is not bundled, so Next does not inline
    // the value at build time: the variable must be set at run time too.
    const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
    if (token) {
        // Telemetry must never stop the app from starting.
        try {
            start(token);
        } catch (error) {
            process.stderr.write(`[telemetry] off: ${error?.stack ?? error}\n`);
        }
    } else {
        process.stdout.write('[telemetry] off: NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is not set at run time\n');
    }
}

function start(token) {
    const { hostname } = require('node:os');
    const { context, diag, DiagLogLevel, logs, SeverityNumber, trace } = require('@opentelemetry/api');
    const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks');
    const { OTLPLogExporter } = require('@opentelemetry/exporter-logs-otlp-http');
    const { registerInstrumentations } = require('@opentelemetry/instrumentation');
    const { ConsoleInstrumentation } = require('@opentelemetry/instrumentation-console');
    const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
    const { resourceFromAttributes } = require('@opentelemetry/resources');
    const { BatchLogRecordProcessor, LoggerProvider } = require('@opentelemetry/sdk-logs');
    const { TracerProvider } = require('@opentelemetry/sdk-trace');
    const { logSafePath } = require('./src/lib/utils/logSafePath.cjs');
    const { POSTHOG_EU_INGEST } = require('./src/lib/utils/posthogHosts.cjs');
    const { defaultDeploymentEnv } = require('./src/lib/utils/deploymentEnv.cjs');
    const { connectingAddress } = require('./src/lib/utils/clientAddress.cjs');

    // Export failures (a wrong token, a 413, PostHog unreachable) go to stderr, not
    // through the patched console. Only errors: Next's own spans raise a warning per
    // request when they are written to after they ended.
    // One short line per failure: while PostHog is unreachable this fires about every 10 s.
    const toStderr = (...args) => process.stderr.write(`[telemetry] ${args.join(' ').replace(/\s+/g, ' ').slice(0, 300)}\n`);
    diag.setLogger({ error: toStderr }, DiagLogLevel.ERROR);

    // The HTTP instrumentation puts 7 frames of its own under each request handler.
    // With Node's default of 10, a synchronous error would lose the frames that matter.
    if (Error.stackTraceLimit < 20) Error.stackTraceLimit = 20;

    const deploymentEnv = process.env.DEPLOYMENT_ENV ?? defaultDeploymentEnv(process.env.NODE_ENV);
    // OpenTelemetry's standard variable: the Notis `start` script sets `notis`.
    const serviceName = process.env.OTEL_SERVICE_NAME || 'opencouncil';
    const url = process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT || `${POSTHOG_EU_INGEST}/i/v1/logs`;

    const loggerProvider = new LoggerProvider({
        resource: resourceFromAttributes({
            'service.name': serviceName,
            'deployment.environment.name': deploymentEnv,
            // The container's hostname: tells apart the lines of two instances, or of an
            // instance and its replacement during a deploy.
            'service.instance.id': hostname(),
            // The commit of the build, as /api/health reports it: lets PostHog compare
            // the logs before and after a deploy.
            ...(process.env.NEXT_PUBLIC_BUILD_COMMIT_SHA && { 'service.version': process.env.NEXT_PUBLIC_BUILD_COMMIT_SHA }),
        }),
        logRecordLimits: { attributeValueLengthLimit: MAX_ATTRIBUTE_CHARS },
        processors: [
            { onEmit: truncateBody, forceFlush: async () => {}, shutdown: async () => {} },
            new BatchLogRecordProcessor({
                maxExportBatchSize: MAX_BATCH_RECORDS,
                exporter: new OTLPLogExporter({ url, compression: 'gzip', headers: { Authorization: `Bearer ${token}` } }),
            }),
        ],
    });
    // The console instrumentation emits through the global logger provider.
    logs.setGlobalLoggerProvider(loggerProvider);

    const requests = loggerProvider.getLogger('opencouncil.requests');
    const requestCounts = { started: 0, ended: 0 };
    const tracerProvider = new TracerProvider({
        spanProcessors: [{
            onStart: () => {},
            onEnd: span => recordRequest(span),
            forceFlush: async () => {},
            shutdown: async () => {},
        }],
    });
    // No propagator: incoming trace headers are client input and must not pick the
    // trace id, or keep a request out of the log by marking it unsampled.
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(tracerProvider);

    registerInstrumentations({
        tracerProvider,
        instrumentations: [
            new ConsoleInstrumentation(),
            new HttpInstrumentation({
                disableOutgoingRequestInstrumentation: true,
                ignoreIncomingRequestHook: request => (request.url ?? '').startsWith('/_next/static/'),
                requestHook: (span, request) => {
                    // The path from the raw request line: the instrumentation's `url.path`
                    // reads `//api/join/<token>` as a host and a path, and the
                    // redaction would miss it.
                    const path = logSafePath(request.url ?? '').slice(0, MAX_ATTRIBUTE_CHARS);
                    span.setAttribute(PATH, path);
                    // App Platform sets `do-connecting-ip` itself. Without it, the socket's
                    // peer, never the first X-Forwarded-For entry, which the client controls.
                    const client = connectingAddress(name => request.headers?.[name]) ?? request.socket?.remoteAddress;
                    if (client) span.setAttribute('client.address', client);
                    requestCounts.started += 1;
                    // A request that stalls the server never ends, so only this line names it.
                    process.stdout.write(`[request] ${span.spanContext().spanId} start ${request.method} ${path}\n`);
                },
                // A response that closes before it finished: the client went away, or the
                // server never answered. The span still reports the default status, 200.
                applyCustomAttributesOnSpan: (span, request, response) => {
                    if (!response.writableFinished) span.setAttribute(ABORTED, true);
                },
            }),
        ],
    });

    // Hold every exit until the last records are sent, or FLUSH_TIMEOUT_MS passes:
    // Next's SIGTERM handler, which drains the server and then calls process.exit,
    // and the boot probe's exit after a failed database connection.
    const exit = process.exit.bind(process);
    let exiting = false;
    process.exit = code => {
        if (exiting) return;
        exiting = true;
        void loggerProvider.forceFlush({ timeoutMillis: FLUSH_TIMEOUT_MS }).catch(() => {}).finally(() => exit(code));
    };
    process.stdout.write(`[telemetry] sending logs to ${new URL(url).host} as ${serviceName} (${deploymentEnv})\n`);
    startRuntimeSamples(loggerProvider.getLogger('opencouncil.runtime'), SeverityNumber, requestCounts);

    /**
     * One record per incoming request, with the client address, to PostHog, and a
     * line without it to stdout. The line and the record carry the span id, which
     * PostHog can filter on.
     */
    function recordRequest(span) {
        const path = span.attributes[PATH];
        // Only the HTTP server spans that requestHook marked; Next's own spans end here too.
        if (typeof path !== 'string') return;
        requestCounts.ended += 1;
        const method = String(span.attributes['http.request.method'] ?? '');
        // 0 when the response failed with an error before it had a status.
        const status = Number(span.attributes['http.response.status_code'] ?? 0);
        const aborted = span.attributes[ABORTED] === true || status === 0;
        const durationMs = Math.round(span.duration[0] * 1000 + span.duration[1] / 1e6);
        const summary = `${method} ${path} ${aborted ? 'aborted' : status} ${durationMs}ms`;

        process.stdout.write(`[request] ${span.spanContext().spanId} ${summary}\n`);
        if (path === HEALTH_PATH && !aborted && status < 500) return;
        const attributes = {
            'http.request.method': method,
            'url.path': path,
            // The route template, for example /[locale]/[cityId]/[meetingId]: Next's own
            // tracing, which our global tracer turns on, writes it onto this span.
            'http.route': span.attributes['http.route'],
            'http.response.status_code': aborted ? undefined : status,
            duration_ms: durationMs,
            aborted,
            'client.address': span.attributes['client.address'],
            'user_agent.original': span.attributes['user_agent.original'],
        };
        // Both fields, with the text in the same case as the console records:
        // PostHog filters and groups by the text.
        const severity = aborted || (status >= 400 && status < 500) ? 'WARN' : status >= 500 ? 'ERROR' : 'INFO';
        requests.emit({
            severityNumber: SeverityNumber[severity],
            severityText: severity.toLowerCase(),
            body: summary,
            context: trace.setSpanContext(context.active(), span.spanContext()),
            attributes: Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined)),
        });
    }
}

/**
 * One record per RUNTIME_SAMPLE_MS with the memory of the process, the garbage
 * collection, the event loop delay and the CPU time of that window, and the same
 * line on stdout. App Platform reports only the memory of the whole container: these
 * records separate the V8 heap from the memory outside it. The stdout line stays in
 * the crash tail of an instance that the platform kills.
 */
function startRuntimeSamples(logger, SeverityNumber, requestCounts) {
    const { totalmem } = require('node:os');
    const { constants, monitorEventLoopDelay, PerformanceObserver } = require('node:perf_hooks');
    const { getHeapSpaceStatistics, getHeapStatistics } = require('node:v8');

    const toMb = bytes => Math.round(bytes / MB);
    const totalMb = toMb(totalmem());

    let gc = { count: 0, majorCount: 0, ms: 0, maxMs: 0 };
    const gcObserver = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
            gc.count += 1;
            gc.ms += entry.duration;
            gc.maxMs = Math.max(gc.maxMs, entry.duration);
            if (entry.detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR) gc.majorCount += 1;
        }
    });
    gcObserver.observe({ entryTypes: ['gc'] });
    // The histogram holds the time between two timer ticks: the resolution plus the delay.
    const LOOP_RESOLUTION_MS = 20;
    const loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    loopDelay.enable();

    let windowStart = Date.now();
    let cpu = process.cpuUsage();
    let endedBefore = requestCounts.ended;

    const sample = () => {
        const now = Date.now();
        const windowMs = Math.max(now - windowStart, 1);
        const memory = process.memoryUsage();
        const heap = getHeapStatistics();
        const spaces = Object.fromEntries(getHeapSpaceStatistics().map(s => [s.space_name, s]));
        const cpuUsed = process.cpuUsage(cpu);
        const rssMb = toMb(memory.rss);
        const rssPercent = Math.round((memory.rss / totalmem()) * 1000) / 10;
        const delayMs = nanoseconds => Math.max(0, Math.round((nanoseconds / 1e6 - LOOP_RESOLUTION_MS) * 10) / 10);
        const attributes = {
            'process.uptime_s': Math.round(process.uptime()),
            window_s: Math.round(windowMs / 1000),
            'memory.total_mb': totalMb,
            'memory.rss_mb': rssMb,
            'memory.rss_percent': rssPercent,
            'memory.heap_used_mb': toMb(memory.heapUsed),
            'memory.heap_total_mb': toMb(memory.heapTotal),
            'memory.heap_limit_mb': toMb(heap.heap_size_limit),
            'memory.heap_old_space_used_mb': toMb(spaces.old_space?.space_used_size ?? 0),
            'memory.heap_large_object_space_used_mb': toMb(spaces.large_object_space?.space_used_size ?? 0),
            'memory.external_mb': toMb(memory.external),
            'memory.array_buffers_mb': toMb(memory.arrayBuffers),
            'memory.malloced_mb': toMb(heap.malloced_memory),
            'gc.count': gc.count,
            'gc.major_count': gc.majorCount,
            'gc.ms': Math.round(gc.ms),
            'gc.max_pause_ms': Math.round(gc.maxMs),
            'event_loop.delay_p50_ms': delayMs(loopDelay.percentile(50)),
            'event_loop.delay_p99_ms': delayMs(loopDelay.percentile(99)),
            'event_loop.delay_max_ms': delayMs(loopDelay.max),
            'cpu.percent': Math.round(((cpuUsed.user + cpuUsed.system) / 1000 / windowMs) * 1000) / 10,
            'requests.count': requestCounts.ended - endedBefore,
            'requests.in_flight': requestCounts.started - requestCounts.ended,
            'process.active_resources': process.getActiveResourcesInfo().length,
        };
        const body =
            `[runtime] rss ${rssMb} MB (${rssPercent}% of ${totalMb} MB), ` +
            `heap ${attributes['memory.heap_used_mb']}/${attributes['memory.heap_total_mb']} MB of ${attributes['memory.heap_limit_mb']} MB, ` +
            `external ${attributes['memory.external_mb']} MB, gc ${gc.count} (${gc.majorCount} major) ${attributes['gc.ms']} ms, ` +
            `loop p99 ${attributes['event_loop.delay_p99_ms']} ms, cpu ${attributes['cpu.percent']}%, ` +
            `${attributes['requests.count']} requests in ${attributes.window_s} s`;
        const severity = rssPercent >= RUNTIME_WARN_MEMORY_PERCENT ? 'WARN' : 'INFO';

        process.stdout.write(`${body}\n`);
        logger.emit({ eventName: RUNTIME_EVENT_NAME, severityNumber: SeverityNumber[severity], severityText: severity.toLowerCase(), body, attributes });

        gc = { count: 0, majorCount: 0, ms: 0, maxMs: 0 };
        loopDelay.reset();
        windowStart = now;
        cpu = process.cpuUsage();
        endedBefore = requestCounts.ended;
    };
    // A failed sample must not reach the app as an uncaught exception, and the samples
    // must never keep the process alive on their own.
    setInterval(() => {
        try {
            sample();
        } catch (error) {
            process.stderr.write(`[telemetry] runtime sample failed: ${error?.message ?? error}\n`);
        }
    }, RUNTIME_SAMPLE_MS).unref();
}

/**
 * Cuts a body to MAX_BODY_BYTES once JSON-escaped, the form the exporter sends:
 * a quote or a control character takes 2 to 6 bytes there.
 */
function truncateBody(record) {
    const body = record.body;
    // Every character takes at most 6 bytes once escaped.
    if (typeof body !== 'string' || body.length * 6 <= MAX_BODY_BYTES) return;
    const escapedBytes = text => Buffer.byteLength(JSON.stringify(text), 'utf8') - 2;
    if (escapedBytes(body) <= MAX_BODY_BYTES) return;
    // Room for the marker, so the result stays within the limit.
    const budget = MAX_BODY_BYTES - 40;
    let keep = 0;
    let high = Math.min(body.length, budget);
    while (keep < high) {
        const mid = Math.ceil((keep + high) / 2);
        if (escapedBytes(body.slice(0, mid)) <= budget) keep = mid;
        else high = mid - 1;
    }
    // Do not end on the first half of a surrogate pair.
    const code = body.charCodeAt(keep - 1);
    if (code >= 0xd800 && code <= 0xdbff) keep -= 1;
    record.setBody(`${body.slice(0, keep)}… [truncated ${body.length - keep} characters]`);
}
