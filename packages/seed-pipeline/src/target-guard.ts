import type { ConnectionInfo } from './greenmask-config';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Query parameters that psql, pg_restore, node-postgres, and Prisma all read the
 * same way. Prisma ignores `port`, `user`, `dbname`, and `password` in the query
 * string, and `service` and `hostaddr` can send libpq to a host that the URL
 * does not show.
 */
const ALLOWED_PARAMS = new Set(['host', 'sslmode', 'connect_timeout', 'application_name']);

/** `scheme://[userinfo@]authority[/path][?query]`. libpq has no fragment: `#` is refused before this runs. */
const URL_PARTS = /^postgres(?:ql)?:\/\/(?:([^@/?]*)@)?([^/?]*)(\/[^?]*)?(?:\?(.*))?$/i;

/** `host[:port]` or `[ipv6][:port]` */
const AUTHORITY = /^(?:\[([^\]]*)\]|([^:]*))(?::(\d+))?$/;

/** `reason` names a host or a parameter, and nothing else of the URL. */
export class RemoteTargetError extends Error {
    constructor(reason: string) {
        super(`refusing the database URL: ${reason}. The seed tools only write to a local database`);
        this.name = 'RemoteTargetError';
    }
}

const NEEDS_ENCODING = 'a special character in it, such as "@", "/", "?" or "#", needs percent-encoding';

export type LocalTarget = ConnectionInfo & { password: string };

function decode(raw: string): string {
    try {
        return decodeURIComponent(raw);
    } catch {
        throw new RemoteTargetError('it has a malformed percent-escape');
    }
}

/**
 * Every seed command writes to a scratch or a developer database, unless the
 * caller trusts a remote host on purpose (`--trust-host`, as a staging refresh
 * does). The Nix shell exports a remote DATABASE_URL from .env, so this check is
 * what stands between a typo and staging.
 *
 * The URL is accepted only in a form that every tool reads as the same single
 * local database: one loopback host or one socket directory (`?host=/path`), the
 * port, user, and database in the URL itself, and no query parameter outside
 * `ALLOWED_PARAMS`. The port, user, and database are required: the child tools
 * run without PGPORT, PGUSER, and PGDATABASE, but node-postgres in this process
 * reads them, so a URL that leaves one out can reach two databases. Query keys
 * are decoded first, as libpq decodes them, so `?%68ost=` counts as `host`.
 * Returns the connection that the URL names.
 *
 * `trustedHosts` adds host names that the caller knows are local, such as `db`,
 * the database service of docker-compose.yml, or chose on purpose, such as the
 * cluster that holds staging. Only a caller that knows that host passes it; a URL
 * alone never makes a host local. That cluster also holds production, so a
 * replace checks the database's name too (assertReplaceableDatabase).
 */
export function parseLocalTarget(url: string, trustedHosts: readonly string[] = []): LocalTarget {
    // libpq reads `#` as text, so `?host=/tmp/x#&host=staging` would reach staging
    // while a URL parser sees only the socket.
    if (url.includes('#')) throw new RemoteTargetError(NEEDS_ENCODING);
    const parts = URL_PARTS.exec(url);
    if (!parts) throw new RemoteTargetError('it is not a postgresql:// URL');
    const [, userinfo = '', authority, path = '', query = ''] = parts;
    // With another "@" in the URL, the split above can be at the wrong place.
    if (`${authority}${path}${query}`.includes('@')) throw new RemoteTargetError(NEEDS_ENCODING);
    if (authority.includes(',')) throw new RemoteTargetError('it names more than one host');
    const hostPort = AUTHORITY.exec(authority);
    if (!hostPort) throw new RemoteTargetError('it does not name one host and port');
    const authorityHost = decode(hostPort[1] ?? hostPort[2]).toLowerCase();

    const params = new Map<string, string>();
    for (const [key, value] of new URLSearchParams(query)) {
        if (!ALLOWED_PARAMS.has(key)) throw new RemoteTargetError(`the query parameter "${key}" is not supported; put the port, user, and database in the URL itself`);
        if (params.has(key)) throw new RemoteTargetError(`the query parameter "${key}" is repeated`);
        params.set(key, value);
    }

    const socketDir = params.get('host');
    if (socketDir?.includes(',')) throw new RemoteTargetError(`host="${socketDir}" names more than one host`);
    if (socketDir !== undefined && !socketDir.startsWith('/')) throw new RemoteTargetError(`host="${socketDir}" is not a socket directory`);
    const isLocal = (host: string) => LOCAL_HOSTS.has(host) || (host !== '' && trustedHosts.some((trusted) => trusted.toLowerCase() === host));
    if (socketDir === undefined && !isLocal(authorityHost)) {
        throw new RemoteTargetError(authorityHost ? `"${authorityHost}" is not a local host` : 'it names no host');
    }
    if (socketDir !== undefined && authorityHost !== '' && !isLocal(authorityHost)) {
        throw new RemoteTargetError(`"${authorityHost}" is not a local host`);
    }

    const colon = userinfo.indexOf(':');
    const user = decode(colon < 0 ? userinfo : userinfo.slice(0, colon));
    const database = decode(path.replace(/^\//, ''));
    if (hostPort[3] === undefined || !user || !database) {
        throw new RemoteTargetError('it must name the port, the user, and the database, as in postgresql://user@localhost:5432/database');
    }
    return {
        host: socketDir ?? authorityHost,
        port: Number(hostPort[3]),
        user,
        database,
        password: colon < 0 ? '' : decode(userinfo.slice(colon + 1)),
    };
}

export function assertLocalTarget(url: string, trustedHosts: readonly string[] = []): void {
    parseLocalTarget(url, trustedHosts);
}
