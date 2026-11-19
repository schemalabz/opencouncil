import { NextResponse } from 'next/server'
import { getRealm } from '@/lib/realm.server'
import { getGeneralSubjects, getMapSubjects, parseMapSubjectFilters, quickRangeStart } from '@/lib/db/subject'
import { searchSubjectsInRealm } from '@/lib/search/core'
import { admitPublicSearch } from '@/lib/search/admission'
import { retryAfterHeader } from '@/lib/api/errors'
import { openDateRange } from '@/lib/search/dateRange'
import { queryFlag } from '@/lib/zod-schemas/primitives'
import { SUBJECT_DOT_THRESHOLD } from '@/lib/landing/landingCore'

// Per-query, and every query is different. Nothing to cache.
export const dynamic = 'force-dynamic';

/**
 * The most results one search puts on the map.
 *
 * Tied to the threshold at which the marker layer degrades pins to plain dots,
 * because that is the reason for the cap: past it a larger set buys no fidelity
 * — and it costs, since every pin near the viewport is an HTML marker the map
 * repositions on every frame of a gesture. Measured against
 * the production index, the broadest single-word queries land in the low
 * hundreds, so the cap bites rarely and the response says when it did.
 */
const MAX_RESULTS = SUBJECT_DOT_THRESHOLD;

/**
 * Search, answered in the landing map's own shape.
 *
 * Elasticsearch ranks; Postgres hydrates. The rows come back through the same
 * finders that back /api/map/subjects, so the client's existing transforms,
 * pins and cards take them unchanged — and they carry the discussion time a
 * search result never had.
 *
 * `order` is the relevance order. The rows are not in it: they arrive in
 * whatever order the database returned, and the client sorts by this.
 */
export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const query = (searchParams.get('q') || '').trim();
        if (!query) {
            return NextResponse.json({ error: 'A query is required' }, { status: 400 });
        }

        const realm = await getRealm();
        // The map's own parser, so the search reads the filters exactly as the
        // map endpoints it is searching over do.
        const filters = parseMapSubjectFilters(searchParams);
        const now = new Date();
        // Either bound alone is a real filter — the map's own endpoints
        // honour one, so a search over them must too, or committing would
        // widen the window the reader just set. A missing end is now, as
        // in those endpoints.
        const dateRange = openDateRange(filters.dateFrom, filters.dateTo, now.toISOString());
        // The quick-range pill (daysBack / monthsBack), as the map endpoints
        // read it: explicit dates replace it. Without it a search under
        // "14 days" returned subjects of any year.
        const windowStart = dateRange ? undefined : quickRangeStart(filters, now);

        // The landing map is public, so the caps of a public search apply.
        const admission = await admitPublicSearch('map', {
            query,
            cityIds: filters.cityIds,
            topicIds: filters.topicIds,
            tier: filters.tier,
            administrativeBodyTypes: filters.bodyTypes,
            dateRange,
            fallbackDateRange: windowStart && { start: windowStart.toISOString(), end: now.toISOString() },
            config: {
                enableSemanticSearch: true,
                size: MAX_RESULTS,
                // Reading the query text for filters is worth a model call once,
                // when the reader commits the search. A caller re-running the
                // same text after changing a filter already holds what it gave.
                extractFilters: queryFlag.catch(true).parse(searchParams.get('extract') ?? undefined),
            },
        }, request.headers);
        if (!admission.ok) {
            return NextResponse.json({ error: 'Too many searches' }, { status: 429, headers: retryAfterHeader(admission.retryAfterMs) });
        }

        const { hits, total, dropped, derivedFilters } = await searchSubjectsInRealm(admission.request, realm, admission.options);

        const subjectIds = hits.map(hit => hit.id);
        if (subjectIds.length === 0) {
            return NextResponse.json({ located: [], general: [], order: [], total: 0, truncated: false, derivedFilters });
        }

        // The search already applied the date window; re-applying the map's
        // default one here would drop results for being older than three months.
        // The tier is the one the search asked for, or the hydration would drop
        // every hit of a secondary body (#829).
        const hydrateFilters = { allTime: true, subjectIds, tier: filters.tier };
        const [located, general] = await Promise.all([
            getMapSubjects(realm, hydrateFilters),
            getGeneralSubjects(realm, hydrateFilters),
        ]);

        return NextResponse.json({
            located,
            general,
            order: subjectIds,
            // Count what came back, not what the index claimed: hydration drops
            // subjects the map excludes anyway, and the index's own total is
            // approximate whenever it had to withhold hits.
            total: located.length + general.reduce((sum, city) => sum + city.subjects.length, 0),
            truncated: total > MAX_RESULTS || dropped > 0,
            derivedFilters,
        });
    } catch (error) {
        console.error('Error searching subjects for map:', error);
        return NextResponse.json({ error: 'Failed to search subjects' }, { status: 500 });
    }
}
