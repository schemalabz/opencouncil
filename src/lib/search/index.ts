"use server";

import { headers } from 'next/headers';
import { SearchRequest, SearchResponse } from './types';
import { searchInRealm } from './core';
import { admitPublicSearch } from './admission';
import { getRealm } from '@/lib/realm.server';
import { searchAuthorityTypesSchema, searchIdSchema, searchLocationSchema } from '@/lib/zod-schemas/search';
import { MAX_LIST_LIMIT } from '@/lib/zod-schemas/listQuery';

// Re-export types
export type {
    SearchResultLight,
    SearchResultDetailed,
    SearchConfig,
} from './types';

/**
 * Search, capped to the realm of the incoming request.
 *
 * This module is a Server Action boundary, so every argument here is
 * caller-controlled — including anything a browser cares to send. The realm is
 * therefore resolved from the request Host and is not part of `SearchRequest`;
 * a client cannot widen the search to another tenant by asking for one.
 *
 * Server-side callers that carry their own realm context and run outside a
 * request scope (the MCP tool handlers) call `searchInRealm` in ./core
 * directly, rather than reaching this entry point.
 *
 * `getRealm` is handed over as a resolver rather than awaited here, so a
 * failure reading the request headers lands in the same logged, sanitized
 * error path as every other search failure.
 *
 * It needs no session, so it passes admitPublicSearch first: that decides
 * whether the search runs and whether its query is read for filters. A
 * refusal is the `limited` field of an empty response, not a throw.
 */
export async function search(
    request: SearchRequest,
    options?: { skipQueryLog?: boolean; searchId?: string }
): Promise<SearchResponse> {
    // The location goes into a geo query as written, and Elasticsearch rejects
    // a bad point: a search failure and an alert for anyone who sends one.
    const location = request.location && searchLocationSchema.parse(request.location);
    // A value that is not a list of kinds must not reach the filter: a string
    // there matches a kind by its letters.
    const authorityTypes = request.authorityTypes && searchAuthorityTypesSchema.parse(request.authorityTypes);
    // The id becomes the primary key of a row, so only a UUID passes.
    const searchId = options?.searchId === undefined ? undefined : searchIdSchema.parse(options.searchId);
    // The page asks for 15 results. The size is the caller's, like the rest
    // of the request, so it has the ceiling that the API has.
    const size = Math.min(Math.max(Math.trunc(Number(request.config?.size)) || 10, 1), MAX_LIST_LIMIT);

    const admission = await admitPublicSearch(
        'page',
        { ...request, location, authorityTypes, config: { ...request.config, size } },
        await headers(),
        { skipQueryLog: options?.skipQueryLog === true, searchId },
    );
    if (!admission.ok) {
        return { results: [], total: 0, dropped: 0, derivedFilters: {}, limited: { retryAfterMs: admission.retryAfterMs } };
    }
    return searchInRealm(admission.request, getRealm, admission.options);
}
