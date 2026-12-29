import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const FORWARDER = join(__dirname, '..', 'docker-studio-forwarder.ts');

async function listen(server: Server): Promise<number> {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return (server.address() as AddressInfo).port;
}

async function readBody(message: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of message) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString();
}

/** Stands in for Prisma Studio 7: it refuses each Origin that does not name its own port. */
function createStudio(): Server {
    const studio = createServer(async (req, res) => {
        const { port } = studio.address() as AddressInfo;
        const { origin } = req.headers;
        if (origin !== undefined && origin !== `http://localhost:${port}` && origin !== `http://127.0.0.1:${port}`) {
            res.writeHead(403).end('Forbidden');
            return;
        }
        res.writeHead(200, { 'content-type': 'text/x-studio' }).end(`${req.method} ${req.url} ${await readBody(req)}`);
    });
    return studio;
}

describe('docker-studio-forwarder', () => {
    let studio: Server;
    let studioPort: number;
    let publishedPort: number;
    let forwarder: ChildProcess;

    function send(options: { method?: string; path?: string; origin?: string; body?: string } = {}) {
        return new Promise<{ status?: number; contentType?: string; body: string }>((resolve, reject) => {
            const req = request({
                host: '127.0.0.1',
                port: publishedPort,
                method: options.method ?? 'GET',
                path: options.path ?? '/',
                headers: options.origin ? { origin: options.origin } : {},
            }, async (res) => {
                resolve({ status: res.statusCode, contentType: res.headers['content-type'], body: await readBody(res) });
            });
            req.on('error', reject);
            req.end(options.body);
        });
    }

    beforeEach(async () => {
        studio = createStudio();
        studioPort = await listen(studio);

        const placeholder = createServer();
        publishedPort = await listen(placeholder);
        placeholder.close();
        await once(placeholder, 'close');

        forwarder = spawn(process.execPath, ['--import', 'tsx', FORWARDER, String(publishedPort), String(studioPort)], {
            stdio: ['ignore', 'pipe', 'inherit'],
        });
        await Promise.race([
            once(forwarder.stdout!, 'data'),
            once(forwarder, 'exit').then(([code]) => { throw new Error(`the forwarder stopped with exit code ${code}`); }),
        ]);
    });

    afterEach(async () => {
        if (forwarder.exitCode === null) {
            forwarder.kill();
            await once(forwarder, 'exit');
        }
        studio.closeAllConnections();
        studio.close();
    });

    it('passes a request and its answer between the published port and Studio', async () => {
        await expect(send({ path: '/studio.js?v=1' })).resolves.toEqual({
            status: 200, contentType: 'text/x-studio', body: 'GET /studio.js?v=1 ',
        });
    });

    it.each(['localhost', '127.0.0.1'])('lets the Studio page that a browser opened on %s query the database', async (host) => {
        const answer = await send({ method: 'POST', path: '/bff', origin: `http://${host}:${publishedPort}`, body: '{"procedure":"query"}' });
        expect(answer).toMatchObject({ status: 200, body: 'POST /bff {"procedure":"query"}' });
    });

    it('refuses a page of another site', async () => {
        await expect(send({ method: 'POST', path: '/bff', origin: 'https://example.com' })).resolves.toMatchObject({ status: 403 });
    });

    it('refuses a page on the host port that has the number of the internal Studio port', async () => {
        await expect(send({ method: 'POST', path: '/bff', origin: `http://localhost:${studioPort}` })).resolves.toMatchObject({ status: 403 });
    });

    it('answers 502 while Studio does not listen, and stays up', async () => {
        studio.closeAllConnections();
        studio.close();
        await once(studio, 'close');
        await expect(send()).resolves.toMatchObject({ status: 502 });

        studio.listen(studioPort, '127.0.0.1');
        await once(studio, 'listening');
        await expect(send()).resolves.toMatchObject({ status: 200 });
    });
});
