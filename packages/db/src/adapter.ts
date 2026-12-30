import { availableParallelism } from 'os';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Pool, PoolClient, PoolConfig, QueryArrayConfig } from 'pg';
import { libpqCompatibleUrl } from './connection-url';

// Prisma 5 read these from the connection string. node-postgres ignores them,
// so they become pool and adapter options here.
const PRISMA_ONLY_PARAMS = ['connection_limit', 'pool_timeout', 'socket_timeout', 'schema'] as const;

// Prisma 5's default pool_timeout, in seconds.
const DEFAULT_POOL_TIMEOUT_SECONDS = 10;

/**
 * The transaction options of every Prisma client. `maxWait` is the wait of a
 * transaction for a connection. Prisma 5 gave an array transaction the pool wait
 * of any other query. Prisma 7 gives it `maxWait`, with a default of 2 seconds,
 * so a pool that is full for a moment would fail it.
 *
 * `timeout` is the time from the start to the COMMIT. Prisma 5 gave an array
 * transaction no limit. Prisma 7 gives it 5 seconds, so a save that waits for a
 * locked row fails. A large decision poll can hold its rows for longer than that.
 *
 * An option of the call wins.
 */
export const TRANSACTION_OPTIONS = { maxWait: DEFAULT_POOL_TIMEOUT_SECONDS * 1000, timeout: 30_000 };

// Prisma 5's default connection_limit, but Prisma 5 counted CPU cores and this
// counts threads: with 2 threads for each core, the pool is larger than before.
// node-postgres defaults to 10, which would triple the connections of a 1-CPU
// App Platform instance to the PgBouncer pool.
const defaultConnectionLimit = () => availableParallelism() * 2 + 1;

// Prisma 5 kept an idle connection for 300 seconds. pg-pool closes it after 10,
// so a quiet process would repeat the TLS handshake for each visit.
const IDLE_TIMEOUT_MS = 300_000;

// The network can drop an idle connection with no signal, and the pool does not
// test a connection before it gives it to a query, which then waits with no
// limit. With keepalive the operating system finds the dead connection while it
// is idle, and the pool removes it. It does not limit a query that runs.
const KEEPALIVE_DELAY_MS = 10_000;

export interface PgAdapterSettings {
    pool: PoolConfig;
    schema?: string;
}

/** The error of `new URL()` holds its input, and here the input holds a password. This one holds no part of it. */
function parseConnectionString(connectionString: string): URL {
    try {
        return new URL(connectionString);
    } catch {
        throw new Error('The database connection string is not a valid URL. A special character in the password, such as "/" or "#", needs percent-encoding.');
    }
}

/**
 * Translates a connection string written for Prisma 5 into node-postgres
 * settings, so that every environment keeps its DATABASE_URL unchanged:
 *
 * - `connection_limit` becomes the pool size (`max`). Without it, the pool
 *   gets Prisma's formula for the default size, 2 × CPUs + 1.
 * - `pool_timeout` (seconds, Prisma's default 10) becomes
 *   `connectionTimeoutMillis`, the wait for a free or new connection.
 * - `socket_timeout` (seconds) becomes `query_timeout`.
 * - `schema` becomes the adapter's schema option.
 * - `sslmode` and its default: see `libpqCompatibleUrl`.
 * - `sslaccept` and `connect_timeout` have no effect. To verify the certificate,
 *   which `sslaccept=strict` did, use `sslmode=verify-full`. `pool_timeout`
 *   limits the wait for a new connection.
 */
export function pgAdapterSettings(connectionString: string): PgAdapterSettings {
    const url = parseConnectionString(connectionString);
    const params = url.searchParams;
    const connectionLimit = params.get('connection_limit');
    const poolTimeout = params.get('pool_timeout');
    const socketTimeout = params.get('socket_timeout');
    const schema = params.get('schema') ?? undefined;
    for (const name of PRISMA_ONLY_PARAMS) {
        params.delete(name);
    }

    const pool: PoolConfig = {
        connectionString: libpqCompatibleUrl(url.toString()),
        max: connectionLimit === null ? defaultConnectionLimit() : Number(connectionLimit),
        connectionTimeoutMillis: Number(poolTimeout ?? DEFAULT_POOL_TIMEOUT_SECONDS) * 1000,
        idleTimeoutMillis: IDLE_TIMEOUT_MS,
        keepAlive: true,
        keepAliveInitialDelayMillis: KEEPALIVE_DELAY_MS,
    };
    if (socketTimeout !== null) {
        pool.query_timeout = Number(socketTimeout) * 1000;
    }
    return { pool, schema };
}

const MISSING_URL = 'No database connection string: set DATABASE_URL (or the URL the caller reads)';

/**
 * Stands in when the URL is missing. Prisma 5 created a client without a URL
 * and failed only at the first query; a build and a test that import the
 * client without querying it depend on that. This keeps it.
 */
class MissingUrlAdapter extends PrismaPg {
    constructor() {
        super({});
    }

    override connect(): never {
        throw new Error(MISSING_URL);
    }

    override connectToShadowDb(): never {
        throw new Error(MISSING_URL);
    }
}

// The engine sends the end of a transaction as a statement with exactly this
// text. A savepoint statement never equals it.
const TRANSACTION_ENDS = new Set(['COMMIT', 'ROLLBACK']);

/** Prisma gives an error with a `code` to the caller as a PrismaClientKnownRequestError with that code. */
const transactionEndedError = () => Object.assign(
    new Error('Transaction API error: The transaction already ended, so this statement was not sent to the database.'),
    { code: 'P2028' },
);

/** Whether Postgres sent this error. A query timeout or a lost connection has no severity. */
const isAnswerOfPostgres = (error: unknown) => typeof (error as { severity?: unknown }).severity === 'string';

/**
 * The connection as one transaction sees it, from BEGIN to release. After
 * COMMIT or ROLLBACK it sends nothing more. The pool gets the connection back
 * only when Postgres answered that statement: without an answer the
 * transaction can still be open, so the connection closes.
 */
function transactionLease(client: PoolClient): PoolClient {
    const releaseToPool = client.release;
    let ended = false;
    let answered = false;

    const query = async (statement: QueryArrayConfig) => {
        if (ended) throw transactionEndedError();
        if (!TRANSACTION_ENDS.has(statement.text)) return client.query(statement);
        ended = true;
        try {
            const result = await client.query(statement);
            answered = true;
            return result;
        } catch (error) {
            answered = isAnswerOfPostgres(error);
            throw error;
        }
    };
    const release = (error?: Error | boolean) =>
        releaseToPool(error ?? (answered ? undefined : new Error('The end of the transaction got no answer')));

    return new Proxy(client, {
        get(target, property) {
            if (property === 'query') return query;
            if (property === 'release') return release;
            const value: unknown = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

/**
 * Gives each transaction its own lease of a connection.
 *
 * @prisma/adapter-pg 7.10.1 needs this. Its `commit()` and `rollback()` release
 * the connection with no check, and nothing below the Prisma client knows that
 * a transaction ended. When a transaction passes its time limit while a nested
 * write waits, the next statement of the write runs after the ROLLBACK and
 * commits by itself. When the ROLLBACK gets no answer, the pool keeps a
 * connection with an open transaction, and later writes on it are lost.
 *
 * Remove this class when tests/integration/transaction-end.test.ts passes
 * without it on a newer version.
 */
class TransactionSafePrismaPg extends PrismaPg {
    override async connect() {
        const adapter = await super.connect();
        const pool: Pool = adapter.underlyingDriver();
        const connect = pool.connect.bind(pool);
        type Callback = Parameters<typeof connect>[0];

        // Only a transaction takes a connection as a promise. `pool.query`
        // passes a callback, and closes the connection itself on an error.
        function connectWithLease(): Promise<PoolClient>;
        function connectWithLease(callback: Callback): void;
        function connectWithLease(callback?: Callback): Promise<PoolClient> | void {
            return callback ? connect(callback) : connect().then(transactionLease);
        }
        pool.connect = connectWithLease;
        return adapter;
    }
}

/** The driver adapter for a Prisma client that connects to `connectionString`. */
export function prismaPg(connectionString: string | undefined): PrismaPg {
    if (!connectionString) {
        return new MissingUrlAdapter();
    }
    const { pool, schema } = pgAdapterSettings(connectionString);
    return new TransactionSafePrismaPg(pool, schema ? { schema } : undefined);
}
