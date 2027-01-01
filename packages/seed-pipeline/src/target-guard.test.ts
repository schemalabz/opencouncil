import { assertLocalTarget, parseLocalTarget, RemoteTargetError } from './target-guard';

describe('assertLocalTarget', () => {
    test.each([
        'postgresql://seed@127.0.0.1:54390/scratch',
        'postgresql://opencouncil@localhost:5432/opencouncil',
        'postgres://opencouncil@localhost:5432/opencouncil',
        'postgresql://opencouncil@[::1]:5432/opencouncil',
        'postgresql://opencouncil@:5432/opencouncil?host=/tmp/oc-pg-abc',
        'postgresql://seed@localhost:5432/scratch?host=/tmp/oc-seed-abc',
        'postgresql://u:secret@localhost:5432/db?sslmode=disable',
    ])('accepts %s', (url) => {
        expect(() => assertLocalTarget(url)).not.toThrow();
    });

    test.each([
        'postgresql://readandwrite:x@db-postgresql-fra1-75673-do-user-14816875-0.h.db.ondigitalocean.com:25060/production?sslmode=require',
        'postgresql://app_staging:x@db-postgresql-fra1-75673-do-user-14816875-0.h.db.ondigitalocean.com:25060/staging',
        'postgresql://u@192.168.1.10/db',
        'postgresql://u@opencouncil.gr/db',
        'evil.host/db?host=/tmp/x',
        'host=localhost dbname=db',
    ])('refuses a remote or unreadable URL: %s', (url) => {
        expect(() => assertLocalTarget(url)).toThrow(RemoteTargetError);
    });

    // libpq applies query parameters after the authority, so a loopback authority
    // does not guarantee a loopback connection.
    test.each([
        'postgresql://u@localhost:5432/db?host=db-prod.example.com',
        'postgresql://u@localhost/db?sslmode=require&host=evil.host',
        'postgresql://u@localhost/db?host=localhost',
        'postgresql://u@/db?host=/tmp/a,evil.host',
        'postgresql://u@/db?host=%zz',
    ])('refuses a host parameter that is not one socket directory: %s', (url) => {
        expect(() => assertLocalTarget(url)).toThrow(RemoteTargetError);
    });

    // Each of these reaches a host the guard would not otherwise see.
    test.each([
        ['a percent-encoded key, which libpq decodes', 'postgresql://u@localhost/db?%68ost=staging.example.com'],
        ['a host list in the authority', 'postgresql://u@localhost:5432,staging.example.com:5432/db'],
        ['a bracketed host list', 'postgresql://u@[::1]:5432,[2001:db8::1]:5432/db'],
        ['a service, which reads a service file', 'postgresql://u@localhost/db?service=prod'],
        ['a hostaddr, which overrides the host', 'postgresql://u@localhost/db?hostaddr=203.0.113.9'],
        ['a repeated host', 'postgresql://u@/db?host=/tmp/x&host=/tmp/y'],
        // libpq has no fragments: it reads the query after "#" and connects to the last host.
        ['a host after "#"', 'postgresql://u@localhost:5432/db?host=/tmp/x#&host=staging.example.com'],
        ['a hostaddr after "#"', 'postgresql://u@localhost:5432/db?host=/tmp/x#?hostaddr=203.0.113.9'],
        ['a service after "#"', 'postgresql://u@localhost:5432/db#?service=prod'],
    ])('refuses %s', (_case, url) => {
        expect(() => assertLocalTarget(url)).toThrow(RemoteTargetError);
    });

    // The child tools run without PGPORT, PGUSER, and PGDATABASE, and node-postgres
    // reads them, so a URL that leaves one out could reach two databases.
    test.each([
        'postgresql://seed@localhost/scratch',
        'postgresql://localhost:5432/scratch',
        'postgresql://seed@localhost:5432',
        'postgresql://seed@localhost:5432/',
        'postgresql://seed@/scratch?host=/tmp/oc-seed-abc',
    ])('refuses %s, which leaves out the port, the user, or the database', (url) => {
        expect(() => assertLocalTarget(url)).toThrow(/must name the port, the user, and the database/);
    });

    // Prisma ignores these in the query string, so it would connect somewhere else than psql.
    test.each(['port=5491', 'user=other', 'dbname=other', 'password=x'])('refuses ?%s, which Prisma does not read', (param) => {
        expect(() => assertLocalTarget(`postgresql://u@localhost/db?host=/tmp/x&${param}`)).toThrow(RemoteTargetError);
    });
});

describe('the message of a refusal', () => {
    const messageFor = (url: string): string => {
        try {
            assertLocalTarget(url);
        } catch (error) {
            return (error as Error).message;
        }
        throw new Error('the URL was accepted');
    };

    test.each([
        ['a slash', 'postgresql://u:PART1/PART2@localhost:5432/db'],
        ['a question mark', 'postgresql://u:PART1?PART2@localhost:5432/db'],
        ['a slash after digits, which look like a port', 'postgresql://u:1234/PART2@localhost:5432/db'],
        ['a question mark after digits', 'postgresql://u:1234?PART2@localhost:5432/db'],
        ['an at sign', 'postgresql://u:PART1@PART2@localhost:5432/db'],
        ['an at sign and a slash', 'postgresql://u:PART1@PART2/PART3@localhost:5432/db'],
        ['a comma and a slash', 'postgresql://u:PART1,PART2/x@localhost:5432/db'],
        ['a hash', 'postgresql://u:PART1#PART2@localhost:5432/db'],
        ['a percent sign', 'postgresql://u:PART1%zzPART2@localhost:5432/db'],
        ['no host after it', 'postgresql://u:PART1'],
        ['no host after it, and a comma', 'postgresql://u:PART1,PART2/db'],
    ])('is a fixed text for a URL that the guard cannot split: %s', (_case, url) => {
        expect(messageFor(url)).not.toMatch(/PART|1234/i);
    });

    test.each(['@', '/', '?', '#'])('says how to write "%s"', (character) => {
        expect(messageFor(`postgresql://u:a${character}b@localhost:5432/db`)).toContain('percent-encoding');
    });

    test('does not blame the user or the password for a character after the host', () => {
        const message = messageFor('postgresql://u:x@localhost:5432/db?application_name=me@laptop');
        expect(message).toContain('percent-encoding');
        expect(message).not.toMatch(/user|password/);
    });

    test('names the host that it refuses', () => {
        expect(messageFor('postgresql://u:x@staging.example.com:5432/db')).toContain('"staging.example.com" is not a local host');
    });
});

describe('trusted hosts', () => {
    test('accepts a host only when the caller trusts it', () => {
        const url = 'postgresql://opencouncil:pw@db:5432/opencouncil?sslmode=disable';
        expect(() => parseLocalTarget(url)).toThrow(RemoteTargetError);
        expect(parseLocalTarget(url, ['db'])).toEqual({ host: 'db', port: 5432, user: 'opencouncil', database: 'opencouncil', password: 'pw' });
        expect(() => parseLocalTarget('postgresql://u@staging.example.com:5432/db', ['db'])).toThrow(RemoteTargetError);
    });

    test('reads a trusted name in any case', () => {
        expect(parseLocalTarget('postgresql://u@Db.Example.Test:5432/db', ['Db.Example.Test']).host).toBe('db.example.test');
    });

    test('refuses a URL with no host, also when the trusted name is empty', () => {
        expect(() => parseLocalTarget('postgresql://u@:5432/db', [''])).toThrow(/it names no host/);
    });
});

describe('parseLocalTarget', () => {
    test.each([
        ['postgresql://seed@127.0.0.1:54390/scratch', { host: '127.0.0.1', port: 54390, user: 'seed', database: 'scratch', password: '' }],
        ['postgresql://seed@localhost:5432/scratch?host=/tmp/oc-seed-AbC123', { host: '/tmp/oc-seed-AbC123', port: 5432, user: 'seed', database: 'scratch', password: '' }],
        ['postgresql://seed@:5433/db?host=/tmp/oc-seed-AbC123', { host: '/tmp/oc-seed-AbC123', port: 5433, user: 'seed', database: 'db', password: '' }],
        ['postgresql://seed@[::1]:5433/scratch', { host: '::1', port: 5433, user: 'seed', database: 'scratch', password: '' }],
        ['postgresql://seed:p%40ss@localhost:5432/my%20db', { host: 'localhost', port: 5432, user: 'seed', database: 'my db', password: 'p@ss' }],
    ])('reads %s', (url, expected) => {
        expect(parseLocalTarget(url)).toEqual(expected);
    });
});
