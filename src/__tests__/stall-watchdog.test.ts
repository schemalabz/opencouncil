/**
 * Black-box test of the stall watchdog that telemetry.cjs starts: the fixture runs
 * in a child process with `node --require telemetry.cjs`, a request blocks its main
 * thread, and the watchdog reports to stdout and to a local OTLP receiver and a
 * local webhook in this process. Nothing reaches PostHog. The slow cases and the
 * gVisor runs are outside the repository.
 */
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { type Child, type Export, get, kill, startPreloaded, startReceiver, toObject, value, waitFor } from './helpers/telemetryHarness';

const FIXTURE = join(__dirname, 'fixtures', 'stall-watchdog.fixture.cjs');
const TOKEN_ENV = { NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_test' };
const STALL_SCOPE = 'opencouncil.stall';
const KILL_AFTER_MS = 3000;
// The worker arms the detection when it first sees the heartbeat change: its first check is 1 s after it starts.
const ARM_MS = 2000;

jest.setTimeout(30_000);

async function startListening(env: Record<string, string | undefined>): Promise<{ child: Child; port: number }> {
    const child = startPreloaded(FIXTURE, env);
    await waitFor(() => /LISTENING (\d+)/.test(child.stdout()));
    return { child, port: Number(/LISTENING (\d+)/.exec(child.stdout())![1]) };
}

/** Sends a request that does not wait for its answer: the handler blocks the server. */
function fire(port: number, path: string): void {
    get(port, path).catch(() => {});
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const stallLines = (child: Child) => child.stdout().split('\n').filter(line => line.startsWith('[stall] '));
const isStall = (entry: Export) => entry.scopes.includes(STALL_SCOPE);

// The fixture lists its threads from /proc, and the watchdog reads the process and
// thread lines from /proc: only Linux has it. The watchdog itself also runs without it.
const itOnLinux = process.platform === 'linux' ? it : it.skip;

interface Alert { content: string; stdout: string }

/** A local webhook that keeps each body, with the stdout of the child when it arrived. */
async function startWebhook(stdout: () => string): Promise<{ server: Server; url: string; alerts: Alert[] }> {
    const alerts: Alert[] = [];
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', (c: Buffer) => { body += c.toString(); });
        req.on('end', () => {
            alerts.push({ content: (JSON.parse(body) as { content: string }).content, stdout: stdout() });
            res.writeHead(204).end();
        });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    return { server, url: `http://127.0.0.1:${address.port}/hook`, alerts };
}

describe('the stall watchdog, off by default', () => {
    itOnLinux('starts no thread and writes no [stall] line', async () => {
        const { child, port } = await startListening({});
        try {
            const threads = (await get(port, '/threads')).body.split(',');
            child.process.kill('SIGTERM');
            await child.exited;
            expect(threads).not.toContain('stall-watchdog');
            expect(child.stdout()).not.toContain('[stall]');
        } finally {
            kill(child);
        }
    });
});

describe('the stall watchdog, with an endless loop in a request handler', () => {
    let receiver: Awaited<ReturnType<typeof startReceiver>>;
    let webhook: Awaited<ReturnType<typeof startWebhook>>;
    let child: Child | undefined;
    let exit: number | string | null;
    // The stdout of the child when each stall export arrived.
    const stdoutAtStallExport: string[] = [];
    const stdout = () => child?.stdout() ?? '';

    beforeAll(async () => {
        receiver = await startReceiver(200, entry => {
            if (isStall(entry)) stdoutAtStallExport.push(stdout());
        });
        webhook = await startWebhook(stdout);
        let port: number;
        ({ child, port } = await startListening({
            ...TOKEN_ENV,
            OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: receiver.url,
            STALL_WATCHDOG: '1',
            STALL_WATCHDOG_THRESHOLD_MS: '2000',
            STALL_WATCHDOG_KILL_AFTER_MS: String(KILL_AFTER_MS),
            DISCORD_WEBHOOK_URL: 'https://hooks.example.test/shared',
            DISCORD_WEBHOOK_URL_INFRA: webhook.url,
        }));
        // A telemetry record of the same process, to compare the resource with.
        await waitFor(() => receiver.exports.some(entry => !isStall(entry)));
        await sleep(ARM_MS);
        fire(port, '/spin');
        exit = await child.exited;
        // The exit can come before the last output of the pipe.
        await waitFor(() => stdout().includes('[stall] killing the process'));
    });

    afterAll(async () => {
        if (child) kill(child);
        await new Promise(r => receiver.server.close(r));
        await new Promise(r => webhook.server.close(r));
    });

    const stallRecords = () => receiver.exports.filter(isStall).flatMap(entry => entry.records);
    const bodies = () => stallRecords().map(record => String(value(record.body)));

    it('detects the stall and lists the request that the HTTP instrumentation saw', () => {
        expect(stallLines(child!)).toContainEqual(expect.stringMatching(/^\[stall\] detected: report [0-9a-f]{12}, /));
        expect(stallLines(child!)).toContainEqual(expect.stringMatching(/^\[stall\] request: \d+ ms GET \/spin$/));
        expect(stallLines(child!)).toContainEqual('[stall] requests in flight: 1 listed, oldest first; 0 more in flight that did not fit the table');
    });

    itOnLinux('names the main thread as the top thread, and the function in the stack', () => {
        const threads = stallLines(child!).filter(line => line.startsWith('[stall] thread '));
        expect(threads[0]).toMatch(/^\[stall\] thread \d+ \(MainThread, main\) R user \d+ system \d+$/);
        expect(stallLines(child!)).toContainEqual(expect.stringMatching(/^\[stall\] {3}at spinInHandler \(.*stall-watchdog\.fixture\.cjs:\d+:\d+\)$/));
    });

    it('sends the report as records with the resource of the telemetry records and one report id', () => {
        const telemetry = receiver.exports.find(entry => !isStall(entry))!;
        for (const entry of receiver.exports.filter(isStall)) expect(entry.resource).toEqual(telemetry.resource);
        const ids = new Set(stallRecords().map(record => toObject(record.attributes)['stall.report_id']));
        expect(ids.size).toBe(1);
        expect(bodies()).toEqual(stallLines(child!).filter(line => !/^\[stall\] (watchdog on|logs:|alert:)/.test(line)));
        expect(stallRecords().every(record => record.severityNumber === 17 && /^\d{19}$/.test(record.timeUnixNano ?? ''))).toBe(true);
    });

    itOnLinux('sends the requests before it reads /proc, and the threads before the stack step starts', () => {
        const deliveries = receiver.exports.filter(isStall).map(entry => entry.records.map(record => String(value(record.body))));
        expect(deliveries[0][0]).toMatch(/^\[stall\] detected: /);
        expect(deliveries[0][deliveries[0].length - 1]).toMatch(/^\[stall\] requests in flight: /);
        expect(stdoutAtStallExport[0]).not.toContain('[stall] process: ');
        expect(deliveries[1][0]).toMatch(/^\[stall\] process: VmRSS \d+ kB, /);
        expect(stdoutAtStallExport[1]).toContain('[stall] thread ');
        expect(stdoutAtStallExport[1]).not.toContain('stack of the main thread');
        expect(deliveries[2][0]).toMatch(/^\[stall\] stack of the main thread/);
    });

    it('sends one short alert, without the request path, before it reads /proc', () => {
        expect(webhook.alerts).toHaveLength(1);
        const [alert] = webhook.alerts;
        expect(alert.content.length).toBeLessThanOrEqual(600);
        expect(alert.content).toMatch(/^\[stall\] .*main thread blocked since .*Requests in flight: 1\. .*stall\.report_id [0-9a-f]{12}\.$/);
        expect(alert.content).not.toContain('/spin');
        expect(alert.stdout).toContain('[stall] requests in flight: ');
        expect(alert.stdout).not.toContain('[stall] process: ');
    });

    it('kills the process after STALL_WATCHDOG_KILL_AFTER_MS, and sends the kill line first', () => {
        expect(exit).toBe('SIGKILL');
        const killLine = bodies()[bodies().length - 1];
        expect(killLine).toMatch(/^\[stall\] killing the process: the main thread did not recover \d+ ms after detection$/);
        const afterMs = Number(/recover (\d+) ms/.exec(killLine)![1]);
        // The report of this stall ends before the kill time; the check runs once a second.
        expect(afterMs).toBeGreaterThanOrEqual(KILL_AFTER_MS);
        expect(afterMs).toBeLessThan(KILL_AFTER_MS + 1500);
    });
});

describe('the stall watchdog, with a block that ends', () => {
    it('reports the recovery with the duration of the block', async () => {
        const { child, port } = await startListening({ STALL_WATCHDOG: '1', STALL_WATCHDOG_THRESHOLD_MS: '2000' });
        try {
            await sleep(ARM_MS);
            await get(port, '/block?ms=4500');
            await waitFor(() => stallLines(child).some(line => line.startsWith('[stall] recovered after')), 10_000);
            const blockedMs = Number(/recovered after (\d+) ms$/.exec(stallLines(child).find(line => line.startsWith('[stall] recovered'))!)![1]);
            expect(blockedMs).toBeGreaterThanOrEqual(4500);
            // The heartbeat runs every 250 ms, and a loaded machine delays the first one after the block.
            expect(blockedMs).toBeLessThan(6500);
        } finally {
            kill(child);
        }
    });
});

describe('the stall watchdog, without a token and with a webhook URL that is not valid', () => {
    itOnLinux('stays on, and says that the requests are not recorded', async () => {
        const { child, port } = await startListening({
            STALL_WATCHDOG: '1',
            STALL_WATCHDOG_THRESHOLD_MS: '1000',
            DISCORD_WEBHOOK_URL: 'hooks.example.test/stall',
        });
        try {
            expect((await get(port, '/threads')).body.split(',')).toContain('stall-watchdog');
            await sleep(ARM_MS);
            await get(port, '/block?ms=2500');
            await waitFor(() => stallLines(child).some(line => line.startsWith('[stall] recovered after')), 10_000);
            expect(stallLines(child)[0]).toMatch(/^\[stall\] watchdog on: .*webhook off: the URL is not valid$/);
            expect(stallLines(child)).toContain('[stall] requests: not recorded (telemetry is off)');
        } finally {
            kill(child);
        }
    });
});

describe('the stall watchdog, with a native call that the inspector cannot interrupt', () => {
    itOnLinux('writes "did not pause", and the main thread goes on without a pause when the call returns', async () => {
        const { child, port } = await startListening({ STALL_WATCHDOG: '1', STALL_WATCHDOG_THRESHOLD_MS: '1000' });
        try {
            await sleep(ARM_MS);
            // Detection after 1-2 s, the thread sample takes 2 s, the pause waits 5 s: the call
            // must last more than 9 s. The rest is for a loaded runner that delays the watchdog.
            await get(port, '/native?ms=14000');
            await waitFor(() => stallLines(child).some(line => line.startsWith('[stall] recovered after')), 10_000);
            // A pause that came now would hold this request.
            expect((await get(port, '/threads')).status).toBe(200);
            await sleep(1500);
            expect(stallLines(child)).toContainEqual(expect.stringMatching(/^\[stall\] main thread did not pause: /));
            expect(stallLines(child).some(line => line.includes('stack of the main thread'))).toBe(false);
            expect((await get(port, '/threads')).status).toBe(200);
        } finally {
            kill(child);
        }
    }, 45_000);
});

describe('the stall watchdog, with a busy but healthy process', () => {
    itOnLinux('writes no report, and a SIGTERM ends the process without a [stall] line', async () => {
        const { child, port } = await startListening({ STALL_WATCHDOG: '1', STALL_WATCHDOG_THRESHOLD_MS: '3000' });
        try {
            expect((await get(port, '/threads')).body.split(',')).toContain('stall-watchdog');
            for (let i = 0; i < 4; i += 1) {
                await get(port, '/block?ms=1000');
                await sleep(300);
            }
            child.process.kill('SIGTERM');
            expect(await child.exited).toBe(0);
            expect(stallLines(child)).toEqual([expect.stringMatching(/^\[stall\] watchdog on: /)]);
        } finally {
            kill(child);
        }
    });
});
