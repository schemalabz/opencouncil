// A managed database of DigitalOcean accepts TLS connections only.
const TLS_ONLY_HOST = /\.db\.ondigitalocean\.com$/i;

/** `scheme://[userinfo@]host[:port]/path`, `?query`, and `#fragment`. The first group is all before the query, the second is the host. */
const URL_PARTS = /^([^/?#]*\/\/(?:[^/?#]*@)?([^/?#:]*)[^?#]*)(?:\?([^#]*))?(#.*)?$/;

/**
 * Makes node-postgres read the TLS settings of `connectionString` as psql and
 * Prisma 5 do.
 *
 * - `sslmode` keeps its libpq meaning for `disable`, `require` and
 *   `verify-full`. Without `uselibpqcompat`, node-postgres 8 reads `require` as
 *   `verify-full`, which rejects the self-signed certificate of DigitalOcean
 *   managed databases. psql and Prisma 5 encrypt without verification.
 * - `prefer` now requires TLS: node-postgres does not fall back to a connection
 *   without it.
 * - Without `sslmode`, psql and Prisma 5 use TLS when the server offers it.
 *   node-postgres never does, so a host that accepts TLS only gets `require`.
 *
 * This works on the text, because `new URL()` refuses the empty host of a
 * socket URL (`postgresql://user@/db?host=/path`), which node-postgres accepts.
 * This module must not import the Prisma adapter: the seed pipeline bundles it.
 */
export function libpqCompatibleUrl(connectionString: string): string {
    const [, base = connectionString, host = '', query = '', fragment = ''] = URL_PARTS.exec(connectionString) ?? [];
    const params = new URLSearchParams(query);
    const added: string[] = [];
    if (!params.has('sslmode') && TLS_ONLY_HOST.test(params.get('host') ?? host)) {
        added.push('sslmode=require');
    }
    if ((params.has('sslmode') || added.length > 0) && !params.has('uselibpqcompat')) {
        added.push('uselibpqcompat=true');
    }
    if (added.length === 0) return connectionString;
    return `${base}?${[query, ...added].filter(Boolean).join('&')}${fragment}`;
}
