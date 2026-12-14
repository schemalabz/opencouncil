/**
 * Shared by the black-box tests of the `--require` preloads (telemetry.cjs and
 * the stall watchdog that it starts): a child process started as
 * `production:start` starts Next, and a local OTLP receiver in this process.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const ROOT = resolve(__dirname, '../../..');
export const TELEMETRY = join(ROOT, 'telemetry.cjs');

export interface OtlpValue { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean }
export interface OtlpKeyValue { key: string; value: OtlpValue }
export interface OtlpLogRecord {
    timeUnixNano?: string;
    severityNumber: number;
    severityText: string;
    body: OtlpValue;
    attributes?: OtlpKeyValue[];
    traceId?: string;
    spanId?: string;
    eventName?: string;
}
interface OtlpExport {
    resourceLogs: { resource: { attributes: OtlpKeyValue[] }; scopeLogs: { scope?: { name?: string }; logRecords: OtlpLogRecord[] }[] }[];
}
export interface Export {
    headers: IncomingHttpHeaders;
    raw: string;
    records: OtlpLogRecord[];
    resource: Record<string, unknown>;
    /** The scope name of each record, in the order of `records`. */
    scopes: (string | undefined)[];
}

export function value(v: OtlpValue): unknown {
    if (v.stringValue !== undefined) return v.stringValue;
    if (v.intValue !== undefined) return Number(v.intValue);
    if (v.doubleValue !== undefined) return v.doubleValue;
    if (v.boolValue !== undefined) return v.boolValue;
    return undefined;
}
export const toObject = (kvs: OtlpKeyValue[] = []) => Object.fromEntries(kvs.map(({ key, value: v }) => [key, value(v)]));

/** A local OTLP logs receiver: keeps each export, gunzipped and parsed. `onExport` runs when an export arrives. */
export async function startReceiver(status = 200, onExport: (entry: Export) => void = () => {}): Promise<{ server: Server; url: string; exports: Export[] }> {
    // Not `exports`: the CommonJS output of this module refers to its own exports by that name.
    const received: Export[] = [];
    const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks);
            const raw = (req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString('utf8');
            const parsed = JSON.parse(raw) as OtlpExport;
            const scopeLogs = parsed.resourceLogs.flatMap(r => r.scopeLogs);
            const entry: Export = {
                headers: req.headers,
                raw,
                records: scopeLogs.flatMap(s => s.logRecords),
                resource: toObject(parsed.resourceLogs[0]?.resource.attributes),
                scopes: scopeLogs.flatMap(s => s.logRecords.map(() => s.scope?.name)),
            };
            received.push(entry);
            onExport(entry);
            res.writeHead(status, { 'content-type': 'application/json' }).end('{}');
        });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    return { server, url: `http://127.0.0.1:${address.port}/v1/logs`, exports: received };
}

export interface Child { process: ChildProcess; stdout: () => string; stderr: () => string; exited: Promise<number | string | null> }

/** Starts `script` with `node --require telemetry.cjs`, as `production:start` starts Next. */
export function startPreloaded(script: string, env: Record<string, string | undefined>): Child {
    let stdout = '';
    let stderr = '';
    const child = spawn(process.execPath, ['--require', TELEMETRY, script], {
        env: { PATH: process.env.PATH, NODE_ENV: 'production', NODE_OPTIONS: '--max-old-space-size=512', ...env },
    });
    child.stdout!.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr!.on('data', (c: Buffer) => { stderr += c.toString(); });
    const exited = new Promise<number | string | null>(r => child.on('exit', (code, signal) => r(code ?? signal)));
    return { process: child, stdout: () => stdout, stderr: () => stderr, exited };
}

export async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) throw new Error('timed out');
        await new Promise(r => setTimeout(r, 20));
    }
}

export function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
    return new Promise((res, rej) => {
        const req = httpRequest({ host: '127.0.0.1', port, path, headers }, response => {
            let body = '';
            response.on('data', c => { body += c; });
            response.on('end', () => res({ status: response.statusCode ?? 0, body }));
        });
        req.on('error', rej);
        req.end();
    });
}

export const kill = (child: Child) => {
    if (child.process.exitCode === null && child.process.signalCode === null) child.process.kill('SIGKILL');
};
