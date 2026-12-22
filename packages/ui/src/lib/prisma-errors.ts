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
 * ("Key (email)=(…) already exists.").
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
        .replace(KEY_VALUE, '$1=([removed]'))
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

// The keys of `meta` that callers read: a raw query has the Postgres code in
// `code` (23505 is a unique violation), and a model call names the fields in
// `target`. Other keys can quote a value: the `message` of a raw query repeats
// the Postgres message with the row, and P2005 and P2006 give the `field_value`.
const META_KEYS = new Set(['code', 'target', 'modelName'])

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
 * `modelName` only (see META_KEYS). The class and the code stay, so
 * `instanceof`, `error.code` and `error.meta.code` checks work as before.
 */
export function withoutArguments(error: unknown): unknown {
    if (!(error instanceof Error) || !PRISMA_ERRORS.has(error.name)) return error
    const frames = (error.stack ?? '').split('\n').filter(line => /^\s+at /.test(line))
    error.message = prismaMessageSummary(error.message)
    error.stack = [`${error.name}: ${error.message}`, ...frames].join('\n')
    const withMeta = error as Error & { meta?: unknown }
    if (withMeta.meta && typeof withMeta.meta === 'object') {
        withMeta.meta = Object.fromEntries(Object.entries(withMeta.meta).filter(([key]) => META_KEYS.has(key)))
    }
    return error
}

/** What withErrorsWithoutArguments needs of a client: the app and Notis generate different client classes. */
interface PrismaErrorEvents {
    $on(event: 'error', listener: (event: { message: string }) => void): void
}

const errorsWithoutArguments = {
    name: 'errors-without-arguments',
    query: {
        async $allOperations({ args, query }: { args: unknown; query: (args: unknown) => Promise<unknown> }) {
            try {
                return await query(args)
            } catch (error) {
                throw withoutArguments(error)
            }
        },
    },
}

/**
 * A Prisma error carries the failed call with its arguments, so any log line
 * or alert that prints it would hold a reader's data. The extension rewrites
 * each error that a query throws to the call and the reason (see
 * withoutArguments), so that every catch block can log the error as it is.
 * Raw queries and the queries in an interactive transaction pass through it too.
 *
 * Prisma's own error log prints the same call with its arguments. It is still
 * the only record of an engine error that no caller sees, such as a pooled
 * connection that the server closed, and of an error that a caller swallows.
 * So the client must take the errors as events (`log: [{ emit: 'event', level:
 * 'error' }]`), and this function logs the summary only. Prisma emits the event
 * for a query that fails in the engine, so an error that a caller expects and
 * handles, such as a unique constraint race, also writes a `prisma:error` line.
 * A validation error that the client raises before the query writes no line.
 *
 * The return type stays the client's own type. The extension has a query
 * component only, so the models, the transactions and the raw queries have the
 * same signatures. Prisma types an extended client as a different type all the
 * same, which no `Prisma.TransactionClient` parameter accepts. The returned
 * client drops `$on` and `$use`, which only this function calls.
 */
export function withErrorsWithoutArguments<Client extends PrismaErrorEvents>(client: Client): Client {
    client.$on('error', event => {
        console.error(`prisma:error ${prismaMessageSummary(event.message)}`)
    })
    const extensible = client as unknown as { $extends(extension: typeof errorsWithoutArguments): unknown }
    return extensible.$extends(errorsWithoutArguments) as Client
}

// A reason line can still quote a value that no pattern above finds: Postgres
// quotes the input of a failed cast ('invalid input syntax for type integer:
// "…"'). The mask hides an email address and a phone number there. Any other
// value stays.
function maskContacts(text: string): string {
    return text
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]')
        .replace(/(?<![\w+])\+[1-9]\d{7,14}(?!\d)/g, '[phone]')
}
