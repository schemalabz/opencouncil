/**
 * Makes Prisma Studio reachable from outside the development container.
 *
 * Studio 7 listens on 127.0.0.1 of the container and has no option for the host,
 * so a published port cannot reach it. docker-entrypoint.sh starts this forwarder
 * on the published port and Studio on a different port.
 *
 * Studio also refuses each request whose Origin names a port other than its own. The
 * page that a browser opens on the published port has that port in its Origin, and
 * a plain TCP forwarder would show a page that can read no data. The forwarder
 * makes the same check against the published port, then removes the header.
 *
 * Usage: node --import tsx scripts/docker-studio-forwarder.ts <published port> <Studio port>
 */
import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream';

const [publishedPort, studioPort] = process.argv.slice(2).map(Number);

// URL drops the port when it is 80, as a browser does.
const ownOrigins = ['localhost', '127.0.0.1'].map(host => new URL(`http://${host}:${publishedPort}`).origin);

createServer((req, res) => {
    const { origin, ...headers } = req.headers;
    if (origin !== undefined && !ownOrigins.includes(origin)) {
        res.writeHead(403).end('Forbidden');
        return;
    }

    const toStudio = request({ host: '127.0.0.1', port: studioPort, method: req.method, path: req.url, headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        pipeline(answer, res, () => {});
    });
    toStudio.on('error', () => {
        if (res.headersSent) {
            res.destroy();
            return;
        }
        res.writeHead(502).end('Prisma Studio does not answer. It can still be starting: see the container log.');
    });
    res.on('close', () => toStudio.destroy());
    req.pipe(toStudio);
}).listen(publishedPort, () => {
    console.log(`Prisma Studio is published at http://localhost:${publishedPort}`);
});
