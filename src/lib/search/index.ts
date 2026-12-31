"use server";

import { headers } from 'next/headers';
import { SearchRequest, SearchResponse } from './types';
import { searchInRealm } from './core';
import { admitPublicSearch } from './admission';
import { getRealm } from '@/lib/realm.server';
import { MAX_RESULT_WINDOW, searchActionRequestSchema, searchIdSchema } from '@/lib/zod-schemas/search';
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
 * refusal is the `limited` field of an empty response, not a throw. A
 * malformed request gets an empty response too: only a script or a
 * hand-edited URL sends one, and a throw alerts the team.
 */
export async function search(
    request: SearchRequest,
    options?: { skipQueryLog?: boolean; searchId?: string }
): Promise<SearchResponse> {
    const nothing: SearchResponse = { results: [], total: 0, dropped: 0, derivedFilters: {} };
    const parsed = searchActionRequestSchema.safeParse(request);
    // The id becomes the primary key of a row, so only a UUID passes.
    const searchId = searchIdSchema.optional().safeParse(options?.searchId);
    if (!parsed.success || !searchId.success) {
        // The page must never send such a request, and its reader sees only "no
        // results". The names of the fields, never their values: a reader typed them.
        const fields = [...(parsed.error?.issues.map((issue) => issue.path.join('.') || 'request') ?? []), ...(searchId.success ? [] : ['searchId'])];
        console.warn('[search] Refused a malformed request:', [...new Set(fields)].join(', '));
        return nothing;
    }
    const { config } = parsed.data;
    // The page asks for 15 results. The size is the caller's, like the rest
    // of the request, so it has the ceiling that the API has.
    const size = Math.min(Math.max(Math.trunc(Number(config?.size)) || 10, 1), MAX_LIST_LIMIT);
    if ((config?.from ?? 0) + size > MAX_RESULT_WINDOW) return nothing;

    const admission = await admitPublicSearch(
        'page',
        { ...parsed.data, config: { ...config, size } },
        await headers(),
        { skipQueryLog: options?.skipQueryLog === true, searchId: searchId.data },
    );
    if (!admission.ok) {
        return { ...nothing, limited: { retryAfterMs: admission.retryAfterMs } };
    }
    return searchInRealm(admission.request, getRealm, admission.options);
}
