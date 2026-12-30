/** @jest-environment node */
import net from 'node:net';
import { inspect } from 'node:util';
import { createPrismaClient } from '../createPrismaClient';

const CANARY_EMAIL = 'canary-pool@example.test';

// A PostgreSQL server that accepts each login (AuthenticationOk, ReadyForQuery)
// and never answers a query, so a query keeps its connection busy.
const LOGIN_OK = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]);

describe('the client of the app, when its pool has no free connection', () => {
    const sockets: net.Socket[] = [];
    let server: net.Server;
    let logged: jest.SpyInstance;
    let client: ReturnType<typeof createPrismaClient>;
    let busy: Promise<unknown>;

    beforeAll(async () => {
        let queryArrived!: () => void;
        const connectionTaken = new Promise<void>((resolve) => { queryArrived = resolve; });
        server = net.createServer((socket) => {
            sockets.push(socket);
            socket.on('error', () => {});
            socket.once('data', () => {
                socket.write(LOGIN_OK);
                socket.once('data', () => queryArrived());
            });
        });
        await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
        const { port } = server.address() as net.AddressInfo;
        client = createPrismaClient(`postgresql://u@127.0.0.1:${port}/x?sslmode=disable&connection_limit=1&pool_timeout=1`);
        busy = client.$queryRaw`SELECT 1`.catch(() => {});
        await connectionTaken;
    });

    beforeEach(() => {
        logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        logged.mockRestore();
    });

    afterAll(async () => {
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
        sockets.forEach((socket) => socket.destroy());
        await busy;
        await client.$disconnect();
        await new Promise((resolve) => { server.close(resolve); });
        quiet.mockRestore();
    });

    it.each([
        ['a query of a model', 'prisma.user.count()', () => client.user.count({ where: { email: CANARY_EMAIL } })],
        ['a raw query', 'prisma.$queryRaw()', () => client.$queryRaw`SELECT ${CANARY_EMAIL}`],
        ['a batch transaction', 'prisma.user.count()', () => client.$transaction([client.user.count({ where: { email: CANARY_EMAIL } })])],
        ['an interactive transaction', 'prisma.$transaction()', () => client.$transaction((tx) => tx.user.count({ where: { email: CANARY_EMAIL } }))],
    ])('names the call and the two possible causes, without its arguments: %s', async (_name, call, run) => {
        const error = await run().then(() => null, (caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        const { message, stack, cause } = error as Error;
        expect(message).toContain(`\`${call}\``);
        expect(message).toContain('The connection pool can be full, or the database can be unreachable.');
        expect(stack).toContain(message);
        expect(cause).toMatchObject({ message: 'timeout exceeded when trying to connect' });
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain(CANARY_EMAIL);
        for (const [line] of logged.mock.calls) {
            expect(line).toContain(`prisma:error \`${call}\``);
            expect(line).not.toContain(CANARY_EMAIL);
        }
    });
});

describe('a transaction of the app, when it waits for a connection', () => {
    const sockets: net.Socket[] = [];
    let server: net.Server;
    let client: ReturnType<typeof createPrismaClient>;

    // Prisma runs an array of one query without a transaction, so the arrays hold two.
    // The server never answers the login, so the pool gives up after 3 s. The
    // default `maxWait` of Prisma, 2 s, would end the wait first, with P2028.
    beforeAll(async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        server = net.createServer((socket) => {
            sockets.push(socket);
            socket.on('error', () => {});
        });
        await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
        const { port } = server.address() as net.AddressInfo;
        client = createPrismaClient(`postgresql://u@127.0.0.1:${port}/x?sslmode=disable&connection_limit=1&pool_timeout=3`);
    });

    afterAll(async () => {
        sockets.forEach((socket) => socket.destroy());
        await client.$disconnect();
        await new Promise((resolve) => { server.close(resolve); });
        jest.restoreAllMocks();
    });

    it.each([
        ['an array transaction', () => client.$transaction([client.user.count(), client.city.count()])],
        ['an interactive transaction', () => client.$transaction((tx) => tx.user.count())],
    ])('waits as long as the pool does: %s', async (_name, run) => {
        await expect(run()).rejects.toThrow('no database connection in time');
    });

    it.each([
        ['an array transaction', () => client.$transaction([client.user.count(), client.city.count()], { maxWait: 200 })],
        ['an interactive transaction', () => client.$transaction((tx) => tx.user.count(), { maxWait: 200 })],
    ])('keeps the `maxWait` of the call: %s', async (_name, run) => {
        await expect(run()).rejects.toMatchObject({ code: 'P2028' });
    });
});
