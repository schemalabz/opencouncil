import { parse } from 'pg-connection-string';
import { libpqCompatibleUrl } from './connection-url';

const DO_HOST = 'main-do-user-1.b.db.ondigitalocean.com';

describe('libpqCompatibleUrl', () => {
    it('makes sslmode=require encrypt without verifying the certificate', () => {
        expect(parse(libpqCompatibleUrl('postgresql://u:p@db.example:25060/db?sslmode=require')).ssl).toEqual({ rejectUnauthorized: false });
    });

    it('keeps the verification of verify-full, on every host', () => {
        expect(parse(libpqCompatibleUrl('postgresql://u:p@db.example/db?sslmode=verify-full')).ssl).toEqual({});
        expect(parse(libpqCompatibleUrl(`postgresql://u:p@${DO_HOST}/db?sslmode=verify-full`)).ssl).toEqual({});
    });

    it.each([
        `postgresql://u:p@${DO_HOST}:25060/db`,
        `postgresql://u:p@${DO_HOST}`,
        `postgresql://${DO_HOST}/db`,
        `postgresql://u:p%40ss@${DO_HOST.toUpperCase()}/db?application_name=x`,
        `postgresql://u@/db?host=${DO_HOST}`,
    ])('encrypts the connection to a DigitalOcean database without sslmode: %s', (url) => {
        expect(parse(libpqCompatibleUrl(url)).ssl).toEqual({ rejectUnauthorized: false });
    });

    it.each([
        ['a host that only contains the suffix', `postgresql://u:p@${DO_HOST}.example.net:5432/db`],
        ['a host with a longer label', 'postgresql://u:p@main.notdb.ondigitalocean.com/db'],
        ['the suffix in the database name', 'postgresql://u:p@localhost/x.db.ondigitalocean.com'],
        ['the suffix in the user name', `postgresql://${DO_HOST}:p@localhost/db`],
        ['a socket directory', `postgresql://u@${DO_HOST}:5432/db?host=/tmp/x`],
        ['a socket directory and an empty host', 'postgresql://u@/db?host=/tmp/x'],
        ['sslmode=disable', `postgresql://u:p@${DO_HOST}/db?sslmode=disable`],
    ])('does not encrypt with %s', (_case, url) => {
        expect(parse(libpqCompatibleUrl(url)).ssl || false).toBe(false);
    });

    it('returns a URL that needs no change as it is', () => {
        for (const url of ['postgresql://u@/db?host=/tmp/x', 'postgresql://u@:5432/db?host=/tmp/x', 'postgresql://u@h/db?sslmode=verify-full&uselibpqcompat=false']) {
            expect(libpqCompatibleUrl(url)).toBe(url);
        }
    });

    it('adds its parameters to the query, before a fragment', () => {
        expect(libpqCompatibleUrl(`postgresql://u@${DO_HOST}/db#x`)).toBe(`postgresql://u@${DO_HOST}/db?sslmode=require&uselibpqcompat=true#x`);
    });
});
