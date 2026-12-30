import { Client } from 'pg';
import { listForeignKeys, type RawFkRow, unindexedForeignKeys, withClient } from './catalog';
import type { CatalogFk } from './normalize';
import { parseLocalTarget } from './target-guard';

/** A minimal stand-in for `pg.Client`, exposing only the `query` method `listForeignKeys` calls. */
function fakeClient(rows: RawFkRow[]): Client {
    return { query: jest.fn().mockResolvedValue({ rows }) } as unknown as Client;
}

describe('listForeignKeys', () => {
    test('rejects a row whose parent has no primary key', async () => {
        const client = fakeClient([
            {
                table: 'Orphan',
                constraint: 'Orphan_parentId_fkey',
                columns: ['parentId'],
                refTable: 'Parentless',
                refColumns: ['id'],
                parentPk: null,
                definition: 'FOREIGN KEY ("parentId") REFERENCES "Parentless"(id)',
            },
        ]);
        await expect(listForeignKeys(client)).rejects.toThrow('Orphan_parentId_fkey: parent Parentless has no primary key');
    });

    test('passes through a row whose parent has a primary key', async () => {
        const client = fakeClient([
            {
                table: 'Child',
                constraint: 'Child_parentId_fkey',
                columns: ['parentId'],
                refTable: 'Parent',
                refColumns: ['id'],
                parentPk: ['id'],
                definition: 'FOREIGN KEY ("parentId") REFERENCES "Parent"(id)',
            },
        ]);
        await expect(listForeignKeys(client)).resolves.toEqual([
            expect.objectContaining({ constraint: 'Child_parentId_fkey', parentPk: ['id'] }),
        ]);
    });
});

describe('unindexedForeignKeys', () => {
    const fk = (table: string, columns: string[]): CatalogFk => ({ table, constraint: `${table}_${columns.join('_')}_fkey`, columns, refTable: 'P', refColumns: columns, parentPk: columns, definition: '' });

    test('names a key that no index of its table leads with', () => {
        const fks = [fk('Decision', ['taskId']), fk('Word', ['utteranceId']), fk('Segment', ['cityId', 'meetingId'])];
        const indexes = [
            { table: 'Word', columns: ['utteranceId', 'id'] },
            // A composite key is covered by an index that leads with its columns in any order.
            { table: 'Segment', columns: ['meetingId', 'cityId', 'startTimestamp'] },
            // An index of another table, or one where the key column is not leading, does not cover it.
            { table: 'Other', columns: ['taskId'] },
            { table: 'Decision', columns: ['subjectId', 'taskId'] },
        ];
        expect(unindexedForeignKeys(fks, indexes).map((k) => k.constraint)).toEqual(['Decision_taskId_fkey']);
    });
});

describe('withClient', () => {
    afterEach(() => jest.restoreAllMocks());

    /** Where and how the driver connects for `url`. */
    async function connection(url: string) {
        jest.spyOn(Client.prototype, 'connect').mockImplementation(async () => {});
        jest.spyOn(Client.prototype, 'end').mockImplementation(async () => {});
        return withClient(url, async ({ host, port, user, database, ssl }) => ({ host, port, user, database, ssl }));
    }

    // psql and Prisma read these URLs in the same way, and they carry the rest of a restore.
    test.each([
        ['sslmode=require', 'postgresql://u:p@db.example:25060/staging?sslmode=require'],
        ['a DigitalOcean host without sslmode', 'postgresql://u:p@main-do-user-1.b.db.ondigitalocean.com:25060/staging'],
    ])('%s encrypts without verifying the certificate', async (_case, url) => {
        expect((await connection(url)).ssl).toEqual({ rejectUnauthorized: false });
    });

    test.each([
        ['postgresql://seed@127.0.0.1:54390/db', '127.0.0.1', 54390],
        ['postgresql://seed@[::1]:5432/db', '::1', 5432],
        ['postgresql://seed@localhost:5432/db?host=/tmp/oc-pg-abc', '/tmp/oc-pg-abc', 5432],
        ['postgresql://seed@localhost:5432/db?sslmode=disable', 'localhost', 5432],
        ['postgresql://seed@localhost:5433/db?host=/tmp/oc-pg-abc&sslmode=disable', '/tmp/oc-pg-abc', 5433],
    ])('connects to the local target %s without TLS', async (url, host, port) => {
        expect(parseLocalTarget(url)).toMatchObject({ host, port });
        expect(await connection(url)).toEqual({ host, port, user: 'seed', database: 'db', ssl: false });
    });
});
