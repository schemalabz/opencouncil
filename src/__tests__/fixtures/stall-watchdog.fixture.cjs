// The app stand-in for stall-watchdog.test.ts, started with `node --require telemetry.cjs`
// as `production:start` starts Next.
const { spawnSync } = require('node:child_process');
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

// One native call that lasts `ms` of wall-clock time: the inspector cannot interrupt it.
// A CPU-bound call sized from a speed sample is not reliable: the load of the machine
// changes between the sample and the call, and the call then ends too early.
function blockInNative(ms) {
    spawnSync(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { env: { PATH: process.env.PATH } });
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
