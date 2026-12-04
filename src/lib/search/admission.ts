import 'server-only';

import { isAutomatedClient } from '@/lib/crawler.server';
import { claimClientWork, claimClientWorkAt } from '@/lib/rate-limit/publicWork';
import { clientIp } from '@/lib/rate-limit/rules';
import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/zod-schemas/search';
import type { SearchOptions, SearchOrigin, SearchRequest } from './types';

/**
 * The public entry points of search. `page` is the search() Server Action
 * behind /search, `map` is the landing map's route, and `api` is the
 * documented POST /api/search.
 */
export type PublicSearchSurface = Exclude<SearchOrigin['surface'], 'mcp'>;

/**
 * A query longer than this is not a question to read filters out of: a
 * person types a few words. It bounds the text that reaches the model.
 */
export const MAX_EXTRACTION_QUERY_LENGTH = 300;

export type SearchAdmission =
    /** The client is past its cap on searches: do not search. */
    | { ok: false; retryAfterMs: number }
    /** Search, with this request and these options. */
    | { ok: true; request: SearchRequest; options: SearchOptions };

/**
 * Every public search comes through here before it reaches the index. A
 * search needs no session, and reading its query for filters is paid work:
 * a model call, and Google lookups when the text names a place. So this one
 * place decides what an anonymous request may start.
 *
 * - A client past the cap of `search` is refused. A program is counted
 *   here too: it gets a search, without the reading.
 * - The filters are read only for a person's question. Not for a program
 *   on `page` or `map`, which only a browser reaches: a crawler that
 *   follows a link to a search must not start a model call. Not for a text
 *   too long to be a question. In each case the search runs on the text
 *   alone.
 * - A reading that is paid counts against the client (`claimReading`). The
 *   search asks on a cache miss only, so a reading that another reader
 *   already paid for is free. Past the cap, the search runs on the text
 *   alone.
 * - A program's query stays out of the record of what people look for.
 * - The text that reaches the index has a maximum length.
 *
 * On `api` a program is the expected caller, so nothing here depends on its
 * user agent. The caps and the cached reading bound its cost.
 *
 * The caller passes the headers of its request: a route has them on its
 * Request, and a Server Action reads them with `headers()`.
 */
export async function admitPublicSearch(
    surface: PublicSearchSurface,
    request: SearchRequest,
    requestHeaders: Headers,
    options?: SearchOptions,
): Promise<SearchAdmission> {
    const automated = surface !== 'api' && isAutomatedClient(requestHeaders);
    const origin: SearchOrigin = { surface, automated };

    const allowance = await claimClientWork('search', requestHeaders);
    if (!allowance.ok) return { ok: false, retryAfterMs: allowance.retryAfterMs };

    // The request is the caller's, so the query can be anything. Only a text
    // is a query, and only its start reaches the index and the embedding.
    const query = typeof request.query === 'string' ? request.query.slice(0, MAX_SEARCH_QUERY_LENGTH) : undefined;
    const text = query?.trim() ?? '';
    const extractFilters = Boolean(text)
        && (request.config?.extractFilters ?? true)
        && !automated
        && text.length <= MAX_EXTRACTION_QUERY_LENGTH;

    // The client is read now: the claim runs later, inside a cached
    // function, where the headers of the request must not be read.
    const client = clientIp(requestHeaders);
    return {
        ok: true,
        request: { ...request, query, config: { ...request.config, extractFilters } },
        options: {
            ...options,
            origin,
            skipQueryLog: options?.skipQueryLog || automated,
            claimReading: async () => (await claimClientWorkAt('search-extraction', client)).ok,
        },
    };
}
