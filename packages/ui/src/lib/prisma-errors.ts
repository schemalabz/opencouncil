/**
 * A Prisma message opens with "Invalid `prisma.x.y()` invocation". In the
 * colorless format (development and tests) the next line names the source
 * file, and a code frame follows. A validation error then shows the argument
 * tree, with the values. The reason comes last, on one or more lines that
 * start at the margin ("Unique constraint failed on the fields: (`email`)",
 * "Error occurred during query execution:" and the ConnectorError). The code
 * frame and the tree are indented, start with "→", or are a lone brace.
 *
 * The summary keeps the opening line and the reason lines. The Postgres
 * detail can repeat the values of a row ("Failing row contains (…)") or of a
 * key, so the detail goes too. A ConnectorError carries the detail as
 * `detail: Some("…")`. A raw query error (P2010) quotes the Postgres message
 * last, with the detail as "DETAIL: …", or with the row or the key alone
 * ("Key (email)=(…) already exists."). A data exception quotes the input of the
 * call ('invalid input syntax for type integer: "…"'), so the input goes too.
 */
export function prismaMessageSummary(message: string): string {
    const lines = message.split('\n').filter(line => line.trim())
    const opening = /^Invalid `[^`]*` invocation/.test(lines[0] ?? '') ? lines[0].trim() : null
    const rest = opening ? lines.slice(1) : lines
    const reason = rest.filter(line => !/^(\s|→|[{}])/.test(line) && !SOURCE_LOCATION.test(line))
    const summary = [opening, ...reason].filter(Boolean).join(' ') || message.trim()
    return maskContacts(summary
        .replace(POSTGRES_DETAIL, 'detail: [removed]')
        .replace(RAW_DETAIL, 'DETAIL: [removed]')
        .replace(FAILING_ROW, 'Failing row contains [removed]')
        .replace(KEY_VALUE, '$1=([removed]')
        .replace(QUOTED_INPUT, '$1[removed]'))
}

// The line after "invocation in" in the colorless format: /path/to/file.ts:110:28
const SOURCE_LOCATION = /^\S+:\d+:\d+$/

const POSTGRES_DETAIL = /detail: Some\("(?:[^"\\]|\\.)*"\)/g

// A value in the row or the key can hold any character, a parenthesis or a
// line break too, so no pattern can find the end of the value. In a raw query
// error the Postgres message comes last, so these remove the rest of the
// summary. A value can hold a carriage return, which `.` does not match.
const RAW_DETAIL = /\bDETAIL: [\s\S]*$/
const FAILING_ROW = /Failing row contains \([\s\S]*$/
// The column names stay: a quoted name can hold a parenthesis.
const KEY_VALUE = /(Key \((?:[^)"]|"[^"]*")*\))=\([\s\S]*$/
// In a data exception (class 22, which Prisma also gives as P2007 and P2020)
// the first quote can open the input. Any other Postgres message quotes the
// names of tables, columns and constraints, which stay, and an input only after
// a colon ('syntax error in tsquery: "…"').
const QUOTED_INPUT = /((?:Code: `22\w{3}`\. Message: `|Invalid input value: |Value out of range for the type: )[^"]*|Code: `[^`]*`\. Message: `[^"]*: )"[\s\S]*$/

interface PrismaErrorMeta {
    code?: unknown
    target?: unknown
    modelName?: unknown
    driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string; fields?: string[] } } }
}

// The codes of an error that Prisma did not map: a failed raw query, and a
// database error with no Prisma code. Only these carry the Postgres code.
const UNMAPPED_CODES = new Set<unknown>(['P2010', 'P2039'])

/**
 * The part of `meta` that callers read: the Postgres code in `code` when Prisma
 * has none of its own (23505 is a unique violation), and the violated constraint
 * in `target`. Prisma 7 keeps both in the error of the driver adapter, and names
 * the index of the constraint, not its columns. That error also quotes values:
 * its `detail` is the row, and its `message` repeats the input of a failed cast.
 * P2005 and P2006 give the `field_value`. So only these keys stay.
 */
function metaWithoutValues(meta: PrismaErrorMeta, prismaCode: unknown): Record<string, unknown> {
    const cause = meta.driverAdapterError?.cause
    const constraint = cause?.constraint
    const kept = {
        modelName: meta.modelName,
        code: meta.code ?? (UNMAPPED_CODES.has(prismaCode) ? cause?.originalCode : undefined),
        target: meta.target ?? constraint?.fields ?? (constraint?.index ? [constraint.index] : undefined),
    }
    return Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined))
}

// By name, not by class: the app and Notis each generate a client, and each
// client has its own copy of these classes.
const PRISMA_ERRORS = new Set([
    'PrismaClientKnownRequestError',
    'PrismaClientUnknownRequestError',
    'PrismaClientValidationError',
    'PrismaClientInitializationError',
    'PrismaClientRustPanicError',
])

/**
 * Rewrites the message and the stack of a Prisma error to the call and the
 * reason, in place. A Prisma error prints the failed call with its arguments
 * (an email, a name, a phone number, an embedding), in its message and again
 * in its stack, in every error format. The meta keeps `code`, `target` and
 * `modelName` only (see metaWithoutValues). The class and the code stay, so
 * `instanceof`, `error.code` and `error.meta.code` checks work.
 */
export function withoutArguments(error: unknown): unknown {
    if (!(error instanceof Error) || !PRISMA_ERRORS.has(error.name)) return error
    // Without the message first: it shows each argument on its own line, so an
    // argument named "at x" reads as a frame, and stays.
    const frames = (error.stack ?? '').replace(error.message, () => '').split('\n').filter(line => /^\s+at /.test(line))
    error.message = prismaMessageSummary(error.message)
    error.stack = [`${error.name}: ${error.message}`, ...frames].join('\n')
    const withMeta = error as Error & { code?: unknown; meta?: unknown }
    if (withMeta.meta && typeof withMeta.meta === 'object') {
        withMeta.meta = metaWithoutValues(withMeta.meta, withMeta.code)
    }
    return error
}

// pg and pg-pool throw these errors with a text only, so Prisma passes them on
// without a code and without the call. The first set ends the wait for a
// connection. Its texts say that a connection failed, also when the pool is full.
const NO_CONNECTION = new Set([
    'timeout exceeded when trying to connect',
    'Connection terminated due to connection timeout',
    'timeout expired',
])
const BROKEN_QUERY = new Set([
    'Query read timeout',
    'Connection terminated unexpectedly',
    'Connection terminated',
    'Client has encountered a connection error and is not queryable',
    'Client was closed and is not queryable',
])

/** The message for a driver error of `call` (`user.count`, `$queryRaw`), or null for any other message. */
function driverErrorMessage(message: string, call: string): string | null {
    const failed = `\`prisma.${call}()\` failed: `
    if (NO_CONNECTION.has(message)) {
        return `${failed}no database connection in time. The connection pool can be full, or the database can be unreachable. (${message})`
    }
    return BROKEN_QUERY.has(message) ? failed + message : null
}

/**
 * The error to throw for a driver error of `call`, or null for any other error.
 * It is a new error with the original as its `cause`, because Prisma can throw
 * one error object to several calls. An error of the driver adapter is not one
 * of these: `src/lib/db/serializable.ts` reads its `cause`, so it must stay.
 */
function namedDriverError(error: unknown, call: string): Error | null {
    const message = error instanceof Error ? driverErrorMessage(error.message, call) : null
    return message === null ? null : new Error(message, { cause: error })
}

/** `user.count` for a call of a model, as in `prisma.user.count()`. A raw query has no model. */
function callName(model: string | undefined, operation: string): string {
    return model ? `${model[0].toLowerCase()}${model.slice(1)}.${operation}` : operation
}

/** What withErrorsWithoutArguments needs of a client: the app and Notis generate different client classes. */
interface PrismaErrorEvents {
    $on(event: 'error', listener: (event: { message: string; target: string }) => void): void
}

interface Operation {
    model?: string
    operation: string
    args: unknown
    query: (args: unknown) => Promise<unknown>
}

type Transaction = (this: unknown, ...input: unknown[]) => Promise<unknown>

const errorsWithoutArguments = (client: { $transaction: Transaction }) => ({
    name: 'errors-without-arguments',
    query: {
        async $allOperations({ model, operation, args, query }: Operation) {
            try {
                return await query(args)
            } catch (error) {
                throw namedDriverError(error, callName(model, operation)) ?? withoutArguments(error)
            }
        },
    },
    client: {
        // The start and the COMMIT of an interactive transaction are not
        // operations, so they do not pass through $allOperations. `this` is the
        // extended client, or the client of the outer transaction.
        async $transaction(this: unknown, ...input: unknown[]) {
            try {
                return await client.$transaction.apply(this, input)
            } catch (error) {
                throw namedDriverError(error, '$transaction') ?? error
            }
        },
    },
})

/**
 * A Prisma error carries the failed call with its arguments, so any log line
 * or alert that prints it would hold a reader's data. The extension rewrites
 * each error that a query throws to the call and the reason (see
 * withoutArguments), so that every catch block can log the error as it is.
 * Raw queries and the queries in an interactive transaction pass through it too.
 * An error of the driver, such as the one for a full pool, names no call: the
 * extension adds it (see namedDriverError).
 *
 * Prisma's own error log prints the same call with its arguments. It is still
 * the only record of an error that a caller swallows. It does not record an
 * idle connection that the server closed: the adapter gives that error to
 * `onPoolError` only, and nothing passes one. So the client must take the
 * errors as events (`log: [{ emit: 'event', level: 'error' }]`), and this
 * function logs the summary only. Prisma emits the event for a query that fails
 * in the engine, so an error that a caller expects and handles, such as a unique
 * constraint race, also writes a `prisma:error` line.
 * A validation error that the client raises before the query writes no line, and
 * neither does an interactive transaction that cannot start or commit.
 *
 * The return type stays the client's own type. The extension changes no
 * signature of the models, the transactions and the raw queries. Prisma types an
 * extended client as a different type all the same, which no
 * `Prisma.TransactionClient` parameter accepts. The returned client drops `$on`
 * and `$use`, which only this function calls.
 */
export function withErrorsWithoutArguments<Client extends PrismaErrorEvents>(client: Client): Client {
    client.$on('error', event => {
        console.error(`prisma:error ${driverErrorMessage(event.message, event.target) ?? prismaMessageSummary(event.message)}`)
    })
    const extensible = client as unknown as {
        $transaction: Transaction
        $extends(extension: ReturnType<typeof errorsWithoutArguments>): unknown
    }
    return extensible.$extends(errorsWithoutArguments(extensible)) as Client
}

// A second layer, for a value that no pattern above finds: the mask hides an
// email address and a phone number in any reason line. Prisma quotes a stored
// value that does not fit its column type ("Expected an integer in column 'x',
// got string: …"). There, any value of another kind stays.
function maskContacts(text: string): string {
    return text
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]')
        .replace(/(?<![\w+])\+[1-9]\d{7,14}(?!\d)/g, '[phone]')
}
