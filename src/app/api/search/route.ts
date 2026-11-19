import { NextRequest, NextResponse } from 'next/server';
import { searchInRealm } from '@/lib/search/core';
import { admitPublicSearch } from '@/lib/search/admission';
import { getRealm } from '@/lib/realm.server';
import { searchRequestSchema } from '@/lib/zod-schemas/search';
import type { SearchRequest } from '@/lib/search/types';
import { searchError, searchRateLimited } from '@/lib/api/errors';
import { paginationOf } from '@/lib/zod-schemas/listQuery';

// Hardcoded search configuration
const SEARCH_CONFIG = {
    enableSemanticSearch: true
} as const;

export async function POST(request: NextRequest) {
    try {
        // Parse and validate the request body
        const body = await request.json();
        const validatedRequest = searchRequestSchema.parse(body);

        // The filters have the search's own names and units, so they pass
        // through. Only paging and detail are API-shaped.
        const { page, pageSize, detailed, extractFilters, ...filters } = validatedRequest;
        const searchRequest: SearchRequest = {
            ...filters,
            config: {
                ...SEARCH_CONFIG,
                extractFilters,
                size: pageSize,
                from: (page - 1) * pageSize,
                detailed
            }
        };

        // The API needs no key, so the caps of a public search apply.
        const admission = await admitPublicSearch('api', searchRequest, request.headers);
        if (!admission.ok) return searchRateLimited(admission.retryAfterMs);

        // Perform the search
        const { results, total, derivedFilters } = await searchInRealm(admission.request, getRealm, admission.options);

        // Return paginated results
        return NextResponse.json({
            results,
            pagination: paginationOf(total, validatedRequest.page, validatedRequest.pageSize),
            // The search reads the query text for filters, so a request that
            // named a municipality or a period in prose comes back narrowed.
            // Reporting it is the difference between a caller that can see the
            // scope it got and one that reads a filtered page as the whole realm.
            derivedFilters
        });
    } catch (error) {
        return searchError(error);
    }
}
