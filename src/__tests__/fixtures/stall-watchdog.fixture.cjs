// The app stand-in for stall-watchdog.test.ts, started with `node --require telemetry.cjs`
// as `production:start` starts Next.
const { pbkdf2Sync } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');

function spinInHandler() {
    let i = 0;
    while (true) i += 1;
}

function blockFor(ms) {
    const started = Date.now();
    while (Date.now() - started < ms);
}

// One native call that lasts about `ms`: the inspector cannot interrupt it.
function blockInNative(ms) {
    // The first call also loads the hash: it would make the sample too slow.
    pbkdf2Sync('password', 'salt', 1000, 32, 'sha256');
    const sample = 200_000;
    const started = Date.now();
    pbkdf2Sync('password', 'salt', sample, 32, 'sha256');
    const iterations = Math.round((sample * ms) / Math.max(1, Date.now() - started));
    pbkdf2Sync('password', 'salt', iterations, 32, 'sha256');
}

const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/spin') return spinInHandler();
    if (url.pathname === '/block') blockFor(Number(url.searchParams.get('ms')));
    if (url.pathname === '/native') blockInNative(Number(url.searchParams.get('ms')));
    if (url.pathname === '/threads') {
        const names = fs.readdirSync('/proc/self/task').map(tid => fs.readFileSync(`/proc/self/task/${tid}/comm`, 'utf8').trim());
        response.end(names.join(','));
        return;
    }
    response.end('ok');
});
// Like Next: close the server on SIGTERM, then exit.
process.on('SIGTERM', () => {
    server.closeAllConnections();
    server.close(() => process.exit(0));
});
server.listen(0, '127.0.0.1', () => {
    console.log('boot line');
    process.stdout.write(`LISTENING ${server.address().port}\n`);
});
