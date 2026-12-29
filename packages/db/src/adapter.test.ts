import { availableParallelism } from 'os';
import { inspect } from 'util';
import { Pool } from 'pg';
import { pgAdapterSettings, prismaPg } from './adapter';

const DO_URL = 'postgresql://u:p@db.example.com:25060/production?sslmode=require&connection_limit=20&pool_timeout=300&socket_timeout=60';

describe('pgAdapterSettings', () => {
    it('moves the Prisma pool parameters into the pool options', () => {
        const { pool } = pgAdapterSettings(DO_URL);
        expect(pool.max).toBe(20);
        expect(pool.connectionTimeoutMillis).toBe(300_000);
        expect(pool.query_timeout).toBe(60_000);
        const params = new URL(pool.connectionString!).searchParams;
        expect(params.has('connection_limit')).toBe(false);
        expect(params.has('pool_timeout')).toBe(false);
        expect(params.has('socket_timeout')).toBe(false);
    });

    it('keeps the libpq meaning of sslmode=require', () => {
        const { pool } = pgAdapterSettings(DO_URL);
        const params = new URL(pool.connectionString!).searchParams;
        expect(params.get('sslmode')).toBe('require');
        expect(params.get('uselibpqcompat')).toBe('true');
    });

    it('does not override an explicit uselibpqcompat', () => {
        const { pool } = pgAdapterSettings('postgresql://u@h/db?sslmode=verify-full&uselibpqcompat=false');
        expect(new URL(pool.connectionString!).searchParams.get('uselibpqcompat')).toBe('false');
    });

    it('encrypts the connection to a DigitalOcean database when the URL has no sslmode', () => {
        const sslmode = (url: string) => new URL(pgAdapterSettings(url).pool.connectionString!).searchParams.get('sslmode');
        expect(sslmode('postgresql://u:p@private-main-do-user-1.b.db.ondigitalocean.com:25061/pool')).toBe('require');
        expect(sslmode('postgresql://u:p@main-do-user-1.b.db.ondigitalocean.com:25060/db?sslmode=verify-full')).toBe('verify-full');
        expect(sslmode('postgresql://u:p@db:5432/db')).toBeNull();
    });

    it('checks an idle connection, so that the pool drops one that the network lost', () => {
        const { pool } = pgAdapterSettings('postgresql://u:p@localhost:5432/db');
        expect(pool.keepAlive).toBe(true);
        expect(pool.keepAliveInitialDelayMillis).toBe(10_000);
    });

    it.each([
        ['an unescaped slash', 'postgresql://canaryuser:canary/secret@canaryhost:5432/canarydb'],
        ['an unescaped hash', 'postgresql://canaryuser:canary#secret@canaryhost:5432/canarydb'],
        ['no scheme', '//canaryuser:canarysecret@canaryhost/canarydb'],
    ])('refuses an invalid URL with %s and prints no part of it', (_case, url) => {
        let error: unknown;
        try {
            prismaPg(url);
        } catch (thrown) {
            error = thrown;
        }
        expect(`${inspect(error, { showHidden: true, depth: null })}${(error as Error).stack}`).not.toMatch(/canary|secret/);
        expect(error).not.toHaveProperty('cause');
        expect((error as Error).message).toMatch(/not a valid URL.*percent-encod/);
    });

    it('uses the Prisma 5 defaults when the URL sets no pool parameters', () => {
        const { pool, schema } = pgAdapterSettings('postgresql://u:p@localhost:5432/db');
        expect(pool.max).toBe(availableParallelism() * 2 + 1);
        expect(pool.query_timeout).toBeUndefined();
        expect(pool.connectionTimeoutMillis).toBe(10_000);
        expect(pool.idleTimeoutMillis).toBe(300_000);
        expect(schema).toBeUndefined();
        expect(pool.connectionString).toBe('postgresql://u:p@localhost:5432/db');
    });

    it('passes the schema parameter to the adapter', () => {
        const { pool, schema } = pgAdapterSettings('postgresql://u@localhost/db?schema=public&sslmode=disable');
        expect(schema).toBe('public');
        expect(new URL(pool.connectionString!).searchParams.has('schema')).toBe(false);
    });
});

describe('prismaPg', () => {
    it('creates an adapter without a URL and fails only when it connects', async () => {
        const adapter = prismaPg(undefined);
        await expect(async () => adapter.connect()).rejects.toThrow('set DATABASE_URL');
    });

    it('gives the pool options and the schema to the adapter', async () => {
        const url = `${DO_URL}&schema=notis`;
        const adapter = await prismaPg(url).connect();
        const pool: Pool = adapter.underlyingDriver();
        expect(pool.options).toMatchObject(pgAdapterSettings(url).pool);
        expect(pool.options).toMatchObject({ max: 20, query_timeout: 60_000, keepAlive: true });
        expect(adapter.getConnectionInfo?.()).toMatchObject({ schemaName: 'notis' });
        await adapter.dispose();
    });
});

describe('the end of a transaction', () => {
    const statement = (sql: string) => ({ sql, args: [], argTypes: [] });
    const REFUSED_BY_POSTGRES = Object.assign(new Error('could not serialize access'), { code: '40001', severity: 'ERROR' });

    /** A transaction on a connection that records its statements and gives `failures[text]` as the answer. */
    async function transaction(failures: Record<string, Error> = {}) {
        const sent: string[] = [];
        const release = jest.fn();
        const connection = {
            query: async ({ text }: { text: string }) => {
                sent.push(text);
                if (failures[text]) throw failures[text];
                return { fields: [], rows: [], rowCount: 0 };
            },
            release,
            on: jest.fn(),
            removeListener: jest.fn(),
        };
        jest.spyOn(Pool.prototype, 'connect').mockImplementation(async () => connection);
        const adapter = await prismaPg('postgresql://u@localhost/db').connect();
        return { tx: await adapter.startTransaction(), sent, release };
    }

    afterEach(() => jest.restoreAllMocks());

    it.each(['COMMIT', 'ROLLBACK'])('sends no statement after %s and rejects it with P2028', async (end) => {
        const { tx, sent } = await transaction();
        await tx.executeRaw(statement(end));
        await expect(tx.executeRaw(statement('INSERT 1'))).rejects.toMatchObject({ code: 'P2028' });
        await expect(tx.queryRaw(statement('SELECT 1'))).rejects.toMatchObject({ code: 'P2028' });
        expect(sent).toEqual(['BEGIN', end]);
    });

    it('refuses a statement while the ROLLBACK still waits for its answer', async () => {
        const { tx, sent } = await transaction();
        const rollback = tx.executeRaw(statement('ROLLBACK'));
        await expect(tx.executeRaw(statement('INSERT 1'))).rejects.toMatchObject({ code: 'P2028' });
        await rollback;
        expect(sent).toEqual(['BEGIN', 'ROLLBACK']);
    });

    it('gives the connection back after an answered end', async () => {
        const { tx, release } = await transaction();
        await tx.executeRaw(statement('COMMIT'));
        await tx.commit();
        expect(release.mock.calls.map(([error]) => error)).toEqual([undefined]);
    });

    it('gives the connection back when Postgres refuses the COMMIT', async () => {
        const { tx, release } = await transaction({ COMMIT: REFUSED_BY_POSTGRES });
        await expect(tx.executeRaw(statement('COMMIT'))).rejects.toMatchObject({ cause: { kind: 'TransactionWriteConflict' } });
        await tx.rollback();
        expect(release.mock.calls.map(([error]) => error)).toEqual([undefined]);
    });

    it.each(['COMMIT', 'ROLLBACK'])('closes the connection when %s gets no answer', async (end) => {
        const { tx, release } = await transaction({ [end]: new Error('Query read timeout') });
        await expect(tx.executeRaw(statement(end))).rejects.toThrow('Query read timeout');
        await tx.rollback();
        expect(release).toHaveBeenCalledWith(expect.any(Error));
    });

    it('closes the connection when no end was sent', async () => {
        const { tx, release } = await transaction();
        await tx.rollback();
        expect(release).toHaveBeenCalledWith(expect.any(Error));
    });

    it('keeps the transaction open through its savepoints', async () => {
        const { tx, sent } = await transaction();
        const statements = ['SAVEPOINT a', 'ROLLBACK TO SAVEPOINT a', 'RELEASE SAVEPOINT a', 'INSERT 1'];
        for (const sql of statements) await tx.executeRaw(statement(sql));
        expect(sent).toEqual(['BEGIN', ...statements]);
    });
});
