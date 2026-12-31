/** @jest-environment node */
import { inspect } from 'node:util';
import { Prisma } from '@prisma/client';
import { prismaMessageSummary, withErrorsWithoutArguments, withoutArguments } from '../prisma-errors';

const CANARY_EMAIL = 'canary-prisma@example.test';
const CANARY_PHONE = '+306900000001';
const CANARY_NAME = 'Maria Canary';
const CANARY_TEXT = 'CANARY-reader-text';

// A raw query error (P2010) as Prisma 5.22 writes it for a NOT NULL violation:
// the Postgres message is the row, in the message and again in meta.message.
// A value of the row can hold a parenthesis and a newline.
const FAILING_ROW = `Failing row contains (sub-3, null, ${CANARY_PHONE}, active, ${CANARY_TEXT} (2)\nsecond line, ${CANARY_NAME}, 2026-12-08 01:23:03.024).`;
const RAW_NOT_NULL = `\nInvalid \`prisma.$executeRaw()\` invocation:\n\n\nRaw query failed. Code: \`23502\`. Message: \`${FAILING_ROW}\``;
const rawNotNullError = () => new Prisma.PrismaClientKnownRequestError(RAW_NOT_NULL, {
    code: 'P2010',
    clientVersion: '5.22.0',
    meta: { code: '23502', message: FAILING_ROW },
});
const CANARIES = [CANARY_PHONE.slice(1), CANARY_NAME, CANARY_TEXT, 'second line'];

// Message shapes as Prisma 5.22 writes them: `minimal` in production, `colorless` elsewhere.
const VALIDATION_MINIMAL = [
    '',
    'Invalid `prisma.user.create()` invocation:',
    '',
    '{',
    '  data: {',
    `    email: "${CANARY_EMAIL}",`,
    '    name: 42',
    '          ~~',
    '  }',
    '}',
    '',
    'Argument `name`: Invalid value provided. Expected String or Null, provided Int.',
].join('\n');
const VALIDATION_COLORLESS = [
    '',
    'Invalid `prisma.user.create()` invocation in',
    '/app/src/lib/db/users.ts:110:28',
    '',
    '  107 }',
    '  108',
    '→ 110 const user = await prisma.user.create({',
    '        data: {',
    `          email: "${CANARY_EMAIL}",`,
    '          name: 42',
    '        }',
    '      })',
    '',
    'Argument `name`: Invalid value provided. Expected String or Null, provided Int.',
].join('\n');

describe('prismaMessageSummary', () => {
    it.each([['minimal', VALIDATION_MINIMAL, ':'], ['colorless', VALIDATION_COLORLESS, ' in']])(
        'gives the call and the reason of a validation error (%s format), without its arguments',
        (_format, message, afterCall) => {
            expect(prismaMessageSummary(message)).toBe('Invalid `prisma.user.create()` invocation' + afterCall
                + ' Argument `name`: Invalid value provided. Expected String or Null, provided Int.');
        },
    );

    it('finds the reason right after the code frame of the colorless format', () => {
        const message = [
            '',
            'Invalid `prisma.user.create()` invocation in',
            '/app/src/lib/db/users.ts:17:44',
            '',
            '  16 await prisma.user.create({ data: { email } })',
            '→ 17 await prisma.user.create(',
            'Unique constraint failed on the fields: (`email`)',
        ].join('\n');
        expect(prismaMessageSummary(message)).toBe('Invalid `prisma.user.create()` invocation in Unique constraint failed on the fields: (`email`)');
    });

    it('keeps every line of a database error, and removes the Postgres detail', () => {
        const message = [
            '',
            'Invalid `prisma.user.update()` invocation:',
            '',
            '',
            'Error occurred during query execution:',
            `ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23502", message: "null value in column \\"name\\" violates not-null constraint", severity: "ERROR", detail: Some("Failing row contains (u1, ${CANARY_EMAIL}, null)."), column: None, hint: None }), transient: false })`,
        ].join('\n');

        const summary = prismaMessageSummary(message);

        expect(summary).toContain('Invalid `prisma.user.update()` invocation: Error occurred during query execution: ConnectorError(');
        expect(summary).toContain('violates not-null constraint');
        expect(summary).toContain('detail: [removed]');
        expect(summary).not.toContain(CANARY_EMAIL);
    });

    it('gives the reason of a known request error and of an initialization error', () => {
        expect(prismaMessageSummary('\nInvalid `prisma.user.create()` invocation:\n\n\nUnique constraint failed on the fields: (`email`)'))
            .toBe('Invalid `prisma.user.create()` invocation: Unique constraint failed on the fields: (`email`)');
        expect(prismaMessageSummary("\nInvalid `prisma.user.findFirst()` invocation:\n\n\nCan't reach database server at `db:5432`\n\nPlease make sure your database server is running at `db:5432`."))
            .toBe("Invalid `prisma.user.findFirst()` invocation: Can't reach database server at `db:5432` Please make sure your database server is running at `db:5432`.");
    });

    it('removes the row of a raw query error, to the end', () => {
        expect(prismaMessageSummary(RAW_NOT_NULL)).toBe(
            'Invalid `prisma.$executeRaw()` invocation: Raw query failed. Code: `23502`. Message: `Failing row contains [removed]',
        );
    });

    it.each([['CRLF', '\r\n'], ['CR', '\r'], ['line separator', '\u2028']])(
        'removes a row whose value holds a %s',
        (_name, separator) => {
            const row = RAW_NOT_NULL.replace('second line', `first${separator}second line`);
            expect(prismaMessageSummary(row)).toBe(prismaMessageSummary(RAW_NOT_NULL));
            // As Prisma 5.22 writes a raw query that casts a text to json.
            const detail = `\nInvalid \`prisma.$queryRaw()\` invocation:\n\n\nRaw query failed. Code: \`22P02\`. Message: \`ERROR: invalid input syntax for type json\nDETAIL: Token "first${separator}${CANARY_NAME}" is invalid.\``;
            expect(prismaMessageSummary(detail)).toBe(
                'Invalid `prisma.$queryRaw()` invocation: Raw query failed. Code: `22P02`. Message: `ERROR: invalid input syntax for type json DETAIL: [removed]',
            );
        },
    );

    it('removes the DETAIL part of a raw query error', () => {
        // As Prisma 5.22 writes a raw CHECK violation (Postgres 16).
        const message = `\nInvalid \`prisma.$executeRaw()\` invocation:\n\n\nRaw query failed. Code: \`23514\`. Message: \`ERROR: new row for relation "chk" violates check constraint "short_name"\nDETAIL: Failing row contains (c1, ${CANARY_NAME}).\``;
        expect(prismaMessageSummary(message)).toBe(
            'Invalid `prisma.$executeRaw()` invocation: Raw query failed. Code: `23514`. Message: `ERROR: new row for relation "chk" violates check constraint "short_name" DETAIL: [removed]',
        );
    });

    it.each([
        ['a name', `Key (name)=(${CANARY_NAME}) already exists.`, 'Key (name)=([removed]'],
        ['a quoted column and a composite key', `Key ("cityId", "a)b")=(athens, ${CANARY_NAME}\r) already exists.`, 'Key ("cityId", "a)b")=([removed]'],
        ['a missing foreign key', `Key ("userId")=(${CANARY_NAME}) is not present in table "User".`, 'Key ("userId")=([removed]'],
    ])('removes the value of a key that a raw query error repeats: %s', (_name, postgres, expected) => {
        const message = `\nInvalid \`prisma.$executeRaw()\` invocation:\n\n\nRaw query failed. Code: \`23505\`. Message: \`${postgres}\``;
        expect(prismaMessageSummary(message)).toBe(
            `Invalid \`prisma.$executeRaw()\` invocation: Raw query failed. Code: \`23505\`. Message: \`${expected}`,
        );
    });

    it.each([
        // As Prisma 7.10.1 writes them (Postgres 16): $queryRaw, a call of a model with its own code, and one without.
        ['a failed cast', `Raw query failed. Code: \`22P02\`. Message: \`invalid input syntax for type integer: "${CANARY_NAME}"\``,
            'Raw query failed. Code: `22P02`. Message: `invalid input syntax for type integer: [removed]'],
        ['an input that holds a quote and a line break', `Raw query failed. Code: \`22P02\`. Message: \`invalid input syntax for type uuid: "x" y\n  ${CANARY_NAME}\n${CANARY_TEXT}"\``,
            'Raw query failed. Code: `22P02`. Message: `invalid input syntax for type uuid: [removed]'],
        ['a number out of range', 'Raw query failed. Code: `22003`. Message: `value "306900000001" is out of range for type integer`',
            'Raw query failed. Code: `22003`. Message: `value [removed]'],
        ['a text search query', `Raw query failed. Code: \`42601\`. Message: \`syntax error in tsquery: "${CANARY_NAME}"\``,
            'Raw query failed. Code: `42601`. Message: `syntax error in tsquery: [removed]'],
        ['a code of Prisma for an input', `Invalid input value: invalid input syntax for type integer: "${CANARY_NAME}"`,
            'Invalid input value: invalid input syntax for type integer: [removed]'],
        ['a code of Prisma for a number', 'Value out of range for the type: value "306900000001" is out of range for type integer',
            'Value out of range for the type: value [removed]'],
        ['a database error without a code of Prisma', `Database error. Code: \`22007\`. Message: \`invalid input syntax for type date: "${CANARY_NAME}"\``,
            'Database error. Code: `22007`. Message: `invalid input syntax for type date: [removed]'],
        // As Prisma 5.22 wrote it.
        ['the severity before the message', `Raw query failed. Code: \`22P02\`. Message: \`ERROR: invalid input syntax for type integer: "${CANARY_EMAIL}"\``,
            'Raw query failed. Code: `22P02`. Message: `ERROR: invalid input syntax for type integer: [removed]'],
    ])('removes the input that Postgres quotes, and keeps the code and the reason: %s', (_name, reason, expected) => {
        expect(prismaMessageSummary(`\nInvalid \`prisma.$queryRaw()\` invocation:\n\n\n${reason}`))
            .toBe(`Invalid \`prisma.$queryRaw()\` invocation: ${expected}`);
    });

    it('keeps the names of a table, a column and a constraint', () => {
        const reason = 'Raw query failed. Code: `23502`. Message: `null value in column "name" of relation "User" violates not-null constraint`';
        expect(prismaMessageSummary(`\nInvalid \`prisma.$executeRaw()\` invocation:\n\n\n${reason}`)).toContain(reason);
    });

    it('masks an address in a reason line of any other form', () => {
        expect(prismaMessageSummary(`\nInvalid \`prisma.$queryRaw()\` invocation:\n\n\nNot a known reason: ${CANARY_EMAIL}`))
            .toBe('Invalid `prisma.$queryRaw()` invocation: Not a known reason: [email]');
    });
});

describe('withoutArguments', () => {
    it('rewrites the message and the stack of a Prisma error in place, and keeps its class and code', () => {
        const error = new Prisma.PrismaClientKnownRequestError(
            `\nInvalid \`prisma.user.create()\` invocation:\n\n{\n  data: { email: "${CANARY_EMAIL}" }\n}\n\nUnique constraint failed on the fields: (\`email\`)`,
            { code: 'P2002', clientVersion: '5.22.0' },
        );

        const result = withoutArguments(error);

        expect(result).toBe(error);
        expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
        expect(error.code).toBe('P2002');
        expect(error.message).toBe('Invalid `prisma.user.create()` invocation: Unique constraint failed on the fields: (`email`)');
        expect(error.stack).toMatch(/^PrismaClientKnownRequestError: Invalid `prisma\.user\.create\(\)` invocation: Unique constraint failed[^\n]*\n\s+at /);
        expect(inspect(error)).not.toContain(CANARY_EMAIL);
        expect(String(error)).not.toContain(CANARY_EMAIL);
    });

    it('a raw query error holds no row values after the rewrite', () => {
        const error = rawNotNullError();

        withoutArguments(error);

        for (const canary of CANARIES) expect(inspect(error, { depth: Infinity })).not.toContain(canary);
        expect(error.code).toBe('P2010');
        expect(error.meta).toEqual({ code: '23502' });
    });

    it('keeps the meta keys that callers read, and drops a key that quotes a value', () => {
        const unique = new Prisma.PrismaClientKnownRequestError('\nInvalid `prisma.user.create()` invocation:\n\n\nUnique constraint failed on the fields: (`email`)', {
            code: 'P2002',
            clientVersion: '5.22.0',
            meta: { modelName: 'User', target: ['email'] },
        });
        const rawUnique = new Prisma.PrismaClientKnownRequestError('\nInvalid `prisma.$executeRaw()` invocation:\n\n\nRaw query failed.', {
            code: 'P2010',
            clientVersion: '5.22.0',
            meta: { code: '23505', message: 'Key ("id")=(wake-1) already exists.' },
        });
        const fieldValue = new Prisma.PrismaClientKnownRequestError('\nInvalid `prisma.user.findFirst()` invocation:\n\n\nThe value stored in the database is invalid.', {
            code: 'P2005',
            clientVersion: '5.22.0',
            meta: { field_name: 'name', field_value: CANARY_NAME },
        });

        withoutArguments(unique);
        withoutArguments(rawUnique);
        withoutArguments(fieldValue);

        expect(unique.meta).toEqual({ modelName: 'User', target: ['email'] });
        expect(rawUnique.meta).toEqual({ code: '23505' });
        expect(fieldValue.meta).toEqual({});
    });

    it('keeps the code and the constraint of a driver adapter error, and drops the values that it quotes', () => {
        // Messages and shapes as Prisma 7.10.1 writes them through @prisma/adapter-pg (Postgres 16).
        const adapterError = (call: string, reason: string, code: string, cause: Record<string, unknown>, modelName?: string) =>
            new Prisma.PrismaClientKnownRequestError(`\nInvalid \`prisma.${call}()\` invocation:\n\n\n${reason}`, {
                code,
                clientVersion: '7.10.1',
                meta: { ...(modelName ? { modelName } : {}), driverAdapterError: { name: 'DriverAdapterError', cause } },
            });
        const checkMessage = 'new row for relation "chk" violates check constraint "short_name"';
        const castMessage = `invalid input syntax for type integer: "${CANARY_NAME}"`;
        const unique = adapterError('user.create', 'Unique constraint failed on the constraint: `User_email_key`', 'P2002',
            { originalCode: '23505', kind: 'UniqueConstraintViolation', constraint: { index: 'User_email_key' }, table: 'User' }, 'User');
        const check = adapterError('$executeRaw', `Raw query failed. Code: \`23514\`. Message: \`${checkMessage}\``, 'P2010',
            { originalCode: '23514', originalMessage: checkMessage, kind: 'postgres', message: checkMessage, detail: `Failing row contains (c1, ${CANARY_NAME}).` });
        const cast = adapterError('$queryRaw', `Raw query failed. Code: \`22P02\`. Message: \`${castMessage}\``, 'P2010',
            { originalCode: '22P02', originalMessage: castMessage, kind: 'InvalidInputValue', message: castMessage });

        for (const error of [unique, check, cast]) {
            withoutArguments(error);
            expect(inspect(error, { depth: Infinity })).not.toContain(CANARY_NAME);
        }

        expect(check.message).toContain(checkMessage);
        expect(cast.message).toBe('Invalid `prisma.$queryRaw()` invocation: Raw query failed. Code: `22P02`. Message: `invalid input syntax for type integer: [removed]');
        expect(unique.meta).toEqual({ modelName: 'User', target: ['User_email_key'] });
        expect(check.meta).toEqual({ code: '23514' });
        expect(cast.meta).toEqual({ code: '22P02' });
    });

    it('rewrites an error of another generated client, whose classes are copies', () => {
        // Notis generates its own client: its error classes have the same names, not the same identity.
        class PrismaClientValidationError extends Error {
            name = 'PrismaClientValidationError';
        }
        const error = new PrismaClientValidationError(VALIDATION_MINIMAL);

        withoutArguments(error);

        expect(error.message).toBe('Invalid `prisma.user.create()` invocation: Argument `name`: Invalid value provided. Expected String or Null, provided Int.');
        expect(inspect(error)).not.toContain(CANARY_EMAIL);
    });

    it('keeps an argument that reads like a stack line out of the stack', () => {
        class PrismaClientValidationError extends Error {
            name = 'PrismaClientValidationError';
        }
        const error = new PrismaClientValidationError(VALIDATION_MINIMAL + `\n      at ${CANARY_EMAIL} (/x.js:1:1): 1`);
        const frames = error.stack!.split('\n').slice(-3);

        withoutArguments(error);

        expect(error.stack).not.toContain(CANARY_EMAIL);
        expect(error.stack!.split('\n').slice(-3)).toEqual(frames);
    });

    it('leaves any other error as it is', () => {
        const error = new Error(`not from Prisma: ${CANARY_EMAIL}`);
        expect(withoutArguments(error)).toBe(error);
        expect(error.message).toContain(CANARY_EMAIL);
    });
});

describe('withErrorsWithoutArguments', () => {
    type ErrorListener = (event: { message: string; target: string }) => void;
    type Operation = { model?: string; operation: string; args: unknown; query: (args: unknown) => Promise<unknown> };
    type Extension = { query: { $allOperations(input: Operation): Promise<unknown> } };

    /** The listener and the extension that withErrorsWithoutArguments gives to a client. */
    function captured() {
        let onError: ErrorListener | undefined;
        let extension: Extension | undefined;
        withErrorsWithoutArguments({
            $on: (_event: 'error', listener: ErrorListener) => { onError = listener; },
            $extends: (given: Extension) => { extension = given; return {}; },
        });
        return { onError: onError!, extension: extension! };
    }

    it("logs a summary of Prisma's error event and rewrites each error that a query throws", async () => {
        let onError: ErrorListener | undefined;
        let extension: Extension | undefined;
        const extended = { extended: true };
        const client = {
            $on: (_event: 'error', listener: ErrorListener) => { onError = listener; },
            $extends: (given: Extension) => { extension = given; return extended; },
        };
        const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

        expect(withErrorsWithoutArguments(client)).toBe(extended);

        onError!({ message: VALIDATION_MINIMAL, target: 'user.create' });
        expect(logged).toHaveBeenCalledTimes(1);
        expect(String(logged.mock.calls[0][0])).toMatch(/^prisma:error Invalid `prisma\.user\.create\(\)` invocation/);
        expect(String(logged.mock.calls[0][0])).not.toContain(CANARY_EMAIL);

        const error = new Prisma.PrismaClientValidationError(VALIDATION_MINIMAL, { clientVersion: '5.22.0' });
        await expect(extension!.query.$allOperations({ model: 'User', operation: 'create', args: {}, query: async () => { throw error; } })).rejects.toBe(error);
        expect(error.message).not.toContain(CANARY_EMAIL);
        logged.mockRestore();
    });

    it('logs the error event of a failed raw query without the row', () => {
        let onError: ErrorListener | undefined;
        const client = {
            $on: (_event: 'error', listener: ErrorListener) => { onError = listener; },
            $extends: () => ({}),
        };
        const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

        withErrorsWithoutArguments(client);
        onError!({ message: RAW_NOT_NULL, target: '$executeRaw' });

        expect(logged).toHaveBeenCalledTimes(1);
        const line = String(logged.mock.calls[0][0]);
        expect(line).toMatch(/^prisma:error Invalid `prisma\.\$executeRaw\(\)` invocation: Raw query failed\. Code: `23502`\./);
        for (const canary of CANARIES) expect(line).not.toContain(canary);
        logged.mockRestore();
    });

    // The texts of pg 8 and pg-pool 3, which have no code.
    it.each([
        ['timeout exceeded when trying to connect', true],
        ['Connection terminated due to connection timeout', true],
        ['timeout expired', true],
        ['Query read timeout', false],
        ['Connection terminated unexpectedly', false],
        ['Connection terminated', false],
        ['Client has encountered a connection error and is not queryable', false],
        ['Client was closed and is not queryable', false],
    ])('names the call of an error of the driver: %s', async (text, noConnection) => {
        const { onError, extension } = captured();
        const thrown = new Error(text);
        const failed = (model: string | undefined, operation: string) => extension.query
            .$allOperations({ model, operation, args: { where: { email: CANARY_EMAIL } }, query: async () => { throw thrown; } })
            .then(() => null, (caught: unknown) => caught as Error);

        const ofModel = await failed('NotificationPreference', 'findMany');
        const ofRaw = await failed(undefined, '$executeRaw');

        expect(ofModel!.message).toContain('`prisma.notificationPreference.findMany()` failed: ');
        expect(ofRaw!.message).toContain('`prisma.$executeRaw()` failed: ');
        for (const error of [ofModel, ofRaw]) {
            expect(error!.message).toContain(text);
            expect(error!.message.includes('The connection pool can be full, or the database can be unreachable.')).toBe(noConnection);
            expect(error!.cause).toBe(thrown);
            expect(inspect(error, { depth: Infinity })).not.toContain(CANARY_EMAIL);
        }
        // Prisma can throw one error to several calls.
        expect(thrown.message).toBe(text);

        const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
        onError({ message: text, target: 'notificationPreference.findMany' });
        expect(logged.mock.calls).toEqual([[`prisma:error ${ofModel!.message}`]]);
        logged.mockRestore();
    });

    it('leaves an error of the driver adapter as it is, with the cause that serializable.ts reads', async () => {
        const { extension } = captured();
        const cause = { originalCode: '40001', kind: 'TransactionWriteConflict' };
        const conflict = Object.assign(new Error('TransactionWriteConflict'), { name: 'DriverAdapterError', cause });

        await expect(extension.query.$allOperations({ model: 'User', operation: 'update', args: {}, query: async () => { throw conflict; } }))
            .rejects.toBe(conflict);
        expect(conflict.cause).toBe(cause);
    });
});
