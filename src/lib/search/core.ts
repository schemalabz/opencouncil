import { randomUUID } from 'node:crypto';
import { Client } from '@elastic/elasticsearch';
import { Prisma, Realm } from '@prisma/client';
import prisma from "@/lib/db/prisma";
import { publicAdministrativeBodyRelation, roleWithRelationsInclude, subjectDecisionSelect, subjectHighlightsInclude } from '@/lib/db/types';
import { TRANSCRIPT_PUBLIC_WHERE } from '@/lib/db/sharing/publicContent';
import { MATCH_FIELDS } from './constants';
import { SearchRequest, SearchResponse, SearchResultLight, SearchResultDetailed, SubjectDocument, ExtractedFilters, DerivedFilters, SearchMatches, RelatedScope, SearchOptions } from './types';
import { buildSearchQuery } from './query';
import { buildRelatedSubjectsQuery, relatedScopeCityIds, RELATED_SUBJECTS_SIZE, type RelatedSubjectSeed } from './related';
import { withIndexProfile, type IndexProfile } from './profile';
import { extractFilters, processFilters, NO_EXTRACTED_FILTERS, SearchBudgetSpentError } from './filters';
import { sendErrorAdminAlert } from '@/lib/discord-core';
import { executeElasticsearchWithRetry } from './retry';
import { partitionHits, reportOrphanedHits, type EsHit } from './hits';
import { getCities, getListedCitiesCached } from '@/lib/db/cities';
import { getCityAuthoritiesInRealm } from '@/lib/db/cityAuthority';
import type { CityAuthority } from '@/lib/db/types';
import { isRegion } from '@/lib/utils/authority';
import { getSecondaryBodyIdsCached } from '@/lib/db/administrativeBodies';
import { logSearchQuery } from '@/lib/db/searchQueries';
import { createCache } from '@/lib/cache/index';
import { env } from '@/env.mjs';
import { resolveSearchDayRange } from '@/lib/dates/cityDateRange';

// Initialize Elasticsearch client
const client = new Client({
    node: env.ELASTICSEARCH_URL,
    auth: {
        apiKey: env.ELASTICSEARCH_API_KEY
    }
});

// Helper function for essential logs that should always be shown
const logEssential = (message: string, data?: any) => {
    console.log(`[Search Analytics] ${message}`, data || '');
};

// Relations needed to turn a speaker segment into a detailed search result entry
const subjectDiscussionSegmentInclude = {
    meeting: {
        include: {
            city: true
        }
    },
    speakerTag: {
        include: {
            person: {
                include: {
                    roles: roleWithRelationsInclude
                }
            }
        }
    },
    utterances: true,
    summary: true
} satisfies Prisma.SpeakerSegmentInclude;

type SubjectDiscussionSegment = Prisma.SpeakerSegmentGetPayload<{ include: typeof subjectDiscussionSegmentInclude }>;

/** The marked-up copies of whichever MATCH_FIELDS this hit matched on.
 * Derived from the field list, so adding a field to MATCH_FIELDS carries it
 * through the request, this mapping, and the SearchMatches type together. */
function matchesOf(highlight: EsHit['highlight']): SearchMatches | undefined {
    if (!highlight) return undefined;
    const entries = MATCH_FIELDS
        .map(field => [field, highlight[field]?.[0]] as const)
        .filter((entry): entry is readonly [(typeof MATCH_FIELDS)[number], string] => entry[1] !== undefined);
    return entries.length ? (Object.fromEntries(entries) as SearchMatches) : undefined;
}

/** One Elasticsearch hit that survived the release re-check, in relevance order.
 *
 * `matches` crosses the retrieval/hydration seam because only the query knows
 * what matched; see SearchMatches. */
export type SubjectSearchHit = {
    id: string;
    score: number;
    matches?: SearchMatches;
};

/** What retrieval knows before anything is hydrated. */
export type SubjectSearchHits = {
    hits: SubjectSearchHit[];
    total: number;
    dropped: number;
    derivedFilters: DerivedFilters;
    /** The id of the SearchQuery row that records this search; see searchSubjectsInRealm. */
    searchId?: string;
};

/**
 * What a failure log and alert say about the call that failed: the query and
 * whatever locates it — the filters of a typed search, the seed and scope of
 * a related-subjects lookup. Strings only, because that is what the alert
 * renders; an undefined field is left out of it.
 */
type SearchFailureContext = Record<string, string | undefined>;

/** The context a typed search fails with: what the person asked for. */
function searchFailureContext(request: SearchRequest, searchId: string | undefined): SearchFailureContext {
    return {
        searchId,
        query: request.query,
        cityIds: request.cityIds?.join(', '),
        authorityTypes: request.authorityTypes?.join(', '),
        personIds: request.personIds?.join(', '),
        partyIds: request.partyIds?.join(', '),
        administrativeBodyIds: request.administrativeBodyIds?.join(', '),
        administrativeBodyTypes: request.administrativeBodyTypes?.join(', '),
        topicIds: request.topicIds?.join(', '),
        dateRange: request.dateRange ? `${request.dateRange.start}..${request.dateRange.end}` : undefined,
        location: request.location
            ? `${request.location.point.lat},${request.location.point.lng} within ${request.location.radiusMeters}m`
            : undefined,
    };
}

/**
 * Log the failure, alert the team, and raise a message that leaks nothing.
 * `source` names the caller in the log and the alert, so a related-subjects
 * failure is not read as a search a person typed. The context is a plain bag
 * rather than a SearchRequest, so a caller with no request — the related
 * path — is not made to fake one that misdescribes what ran.
 */
function failSearch(error: unknown, source: string, context: SearchFailureContext): never {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    // The query and the location stay out of the log: the reader wrote the one
    // and chose the other. The alert keeps both, so that the team can repeat
    // the failed search.
    const { query, location, ...loggedContext } = context;
    logEssential(`${source} Session Failed`, { error: errorMessage, ...loggedContext, queryLength: query?.length, hasLocation: location !== undefined });

    // Notify team via Discord (fire-and-forget)
    sendErrorAdminAlert({ source, error: errorMessage, context }).catch(() => {});

    throw new Error('Failed to execute search');
}

/**
 * The realm to search, either resolved already or as a resolver to call. The
 * resolver form exists so that `getRealm()` — which reads the request headers
 * and can therefore fail — runs inside the error handling below, instead of
 * throwing raw past it in the caller's argument list.
 */
export type RealmSource = Realm | (() => Promise<Realm>);

/**
 * The index can be stale: a meeting unreleased after indexing must not
 * surface. The database is the source of truth, so every id the index answers
 * with is re-checked here before anything downstream trusts it. Only the
 * release flag is read, so the check costs one narrow query instead of riding
 * along with the full hydration it used to sit inside. `source` and
 * `queryLabel` name the caller and its query in the alert a dropped hit raises.
 */
async function resolveVisibleHits(
    esHits: EsHit[],
    source: string,
    queryLabel: string,
): Promise<{ hits: SubjectSearchHit[]; dropped: number }> {
    const hitIds = esHits
        .map(hit => hit._source?.id)
        .filter((id): id is string => id !== undefined);

    const visible = await prisma.subject.findMany({
        where: { id: { in: hitIds } },
        select: { id: true, councilMeeting: { select: { released: true } } },
    });
    const visibleById = new Map(visible.map(subject => [subject.id, subject]));

    const { resolved, orphanedIds, unreleasedIds, droppedWithoutSource } = partitionHits(
        esHits,
        visibleById,
        subject => subject.councilMeeting.released,
    );

    if (orphanedIds.length > 0 || unreleasedIds.length > 0 || droppedWithoutSource > 0) {
        logEssential('[Search] Dropped unresolvable hits', { orphanedIds, unreleasedIds, droppedWithoutSource });
        void reportOrphanedHits({
            orphanedIds,
            unreleasedIds,
            droppedWithoutSource,
            query: queryLabel,
            index: env.ELASTICSEARCH_INDEX,
            source,
        });
    }

    const dropped = esHits.length - resolved.length;
    return {
        hits: resolved.map(({ hit, subject }) => ({
            id: subject.id,
            score: hit._score || 0,
            matches: matchesOf(hit.highlight),
        })),
        dropped,
    };
}

/**
 * Retrieval: everything up to the point where a hit becomes a row. Runs the
 * query, re-checks visibility, and answers with ids in relevance order.
 *
 * Split out from `searchInRealm` because hydration is the expensive half and
 * not every caller wants the shape it produces. A `SearchResultLight` carries
 * the subject's introducer, every contribution with each speaker's roles, its
 * highlights, its decision — the map wants a pin and a card, and would discard
 * nearly all of it. Callers like that hydrate the ids themselves, in whatever
 * shape their surface actually needs.
 *
 * Deliberately NOT a Server Action: the realm decides which tenant's data the
 * search may reach, so it must come from the server (the request Host, or the
 * MCP request context), never from a caller who could name any realm.
 */
export async function searchSubjectsInRealm(
    request: SearchRequest,
    realmSource: RealmSource,
    options?: SearchOptions
): Promise<SubjectSearchHits> {
    // Persist the query for usage analytics. Skipped for paginated requests
    // (same query, next page), filter-only searches and internal callers.
    // The row's id names the query everywhere else: in the log lines and the
    // alert below, and in the analytics events of the page. The page picks the
    // id before it asks, and sends it again with each later run of the query
    // (a filter change, another page), so the id names every run, while only
    // the first one writes the row. The text itself stays in the row.
    const queryText = request.query?.trim() ?? '';
    const writesRow = !options?.skipQueryLog && queryText !== '' && (request.config?.from ?? 0) === 0;
    const searchId = options?.searchId ?? (writesRow ? randomUUID() : undefined);
    // Before the realm resolves, so that a search that fails there still has
    // the row that its alert and its events name.
    if (writesRow && searchId) void logSearchQuery(queryText, searchId);
    try {
        const realm = typeof realmSource === 'function' ? await realmSource() : realmSource;

        // Tenant isolation: a search never leaves the realm it arrived on. An
        // absent city filter defaults to the realm's municipalities, and an
        // explicit one keeps only the ids inside the realm — so a city from
        // another realm narrows the search to nothing rather than reaching
        // across the boundary. The cap is applied here rather than on the
        // index's `city_realm` field so it holds for documents indexed before
        // that field existed.
        const hasExplicitCityFilter = Boolean(request.cityIds?.length);
        // Each city keeps its kind of authority: a region is no candidate
        // for the place lookups of processFilters.
        const realmCities: CityAuthority[] = request.cityIds?.length
            ? await getCityAuthoritiesInRealm(request.cityIds, realm)
            : (await getCities({}, realm)).map(({ id, authorityType }) => ({ id, authorityType }));
        // The authority filter is a list of city ids too, like the realm cap:
        // the index has no field for the kind of authority.
        const ofRequestedKind = (city: CityAuthority) =>
            !request.authorityTypes?.length || request.authorityTypes.includes(city.authorityType);
        const cities = realmCities.filter(ofRequestedKind);
        const cityIds = cities.map(city => city.id);

        // Every candidate city was filtered out (or the realm has none), so
        // nothing can match. Returning early matters: an empty list means "no
        // city filter" to buildFilters, which would search every realm.
        if (cityIds.length === 0) {
            logEssential('Search Session Skipped — no city in realm', { searchId, realm, authorityTypes: request.authorityTypes });
            return { hits: [], total: 0, dropped: 0, derivedFilters: {}, searchId };
        }

        // The log names the filters, not the query text or the location: both
        // come from the reader.
        logEssential('Search Session Started', {
            searchId,
            queryLength: request.query?.length ?? 0,
            realm,
            origin: options?.origin,
            filters: {
                cityIds,
                authorityTypes: request.authorityTypes,
                personIds: request.personIds,
                partyIds: request.partyIds,
                administrativeBodyIds: request.administrativeBodyIds,
                administrativeBodyTypes: request.administrativeBodyTypes,
                topicIds: request.topicIds,
                dateRange: request.dateRange,
                fallbackDateRange: request.fallbackDateRange,
                hasLocation: request.location !== undefined
            }
        });

        // Reading filters out of the query text is for callers whose whole
        // query is one free-text box. It costs a model call, plus a geocode per
        // candidate city when the query names a place, so a caller that already
        // holds its filters can decline both.
        const derivingFilters = request.config?.extractFilters ?? true;

        // Extract filters from the query using AI (non-fatal — search works without it)
        let extractedFilters: ExtractedFilters = NO_EXTRACTED_FILTERS;
        if (queryText && derivingFilters) {
            try {
                extractedFilters = await extractFilters(queryText, realm, options?.claimReading);
                logEssential('[Search] Extracted filters:', { ...extractedFilters, locationName: extractedFilters.locationName === null ? null : '[named]' });
            } catch (error) {
                // A spent budget is expected under load, and the limiter has told the team.
                if (error instanceof SearchBudgetSpentError) {
                    console.warn(`[Search] ${error.message}, continuing without AI filters`);
                } else {
                    console.error('[Search] AI filter extraction failed, continuing without AI filters:', error);
                }
            }
        }

        // Process filters and resolve locations (non-fatal)
        let processedFilters: Awaited<ReturnType<typeof processFilters>> = {
            cityIds: undefined,
            dateRange: undefined,
            locations: undefined,
        };
        if (derivingFilters) {
            try {
                processedFilters = await processFilters(extractedFilters, realm, cities);
            } catch (error) {
                console.error('[Search] Filter processing failed, continuing without processed filters:', error);
            }
        }

        // The AI's reading of the query text is advisory: it only fills in a
        // filter the caller left unset, and never replaces one they set. The
        // caller's filters are the ones the UI shows, so letting the extraction
        // win would search a municipality or period that contradicts the pills
        // on screen. An extracted city id outside the realm is dropped too —
        // the model reads a realm-scoped list but can still name anything.
        // A caller's point names the place as well: a city read from the text
        // ("πάρκα στο Χαλάνδρι" with a point in Athens) would lie outside it and
        // leave nothing, so it is ignored. A period read from the text still
        // applies. An extracted city of a kind that the caller's authority
        // filter excludes is dropped as well: "Χαλάνδρι" in the text does not
        // bring a municipality into a search of the regions.
        const extractedCityIds = !hasExplicitCityFilter && !request.location && processedFilters.cityIds?.length
            ? (await getCityAuthoritiesInRealm(processedFilters.cityIds, realm)).filter(ofRequestedKind).map(city => city.id)
            : [];

        // Merge with explicit filters. A calendar day of the range is a day
        // in the city's zone, not the UTC day that Elasticsearch would read.
        // The fallback window comes last: it is the caller's default, not a
        // period the reader set, so a period in the text still applies.
        const mergedCityIds = extractedCityIds.length > 0 ? extractedCityIds : cityIds;
        const mergedDateRange = request.dateRange ?? processedFilters.dateRange ?? request.fallbackDateRange;
        const mergedRequest: SearchRequest = {
            ...request,
            cityIds: mergedCityIds,
            dateRange: mergedDateRange && await resolveSearchDayRange(mergedCityIds, mergedDateRange),
        };

        // Report back the filters the query text supplied, so a caller showing
        // filters on screen can show these too rather than narrowing silently.
        // Mirrors the merge above: a field is derived exactly when the merge
        // took the extraction's value instead of the caller's.
        const derivedFilters: DerivedFilters = {
            ...(extractedCityIds.length > 0 && { cityIds: extractedCityIds }),
            ...(!request.dateRange && processedFilters.dateRange && { dateRange: processedFilters.dateRange }),
            ...(processedFilters.locations && { locations: processedFilters.locations }),
        };

        logEssential('Executing search query', {
            hasSemanticSearch: request.config?.enableSemanticSearch
        });

        // Build and execute the search query with retry logic, against the
        // index the alias serves and with that index's thresholds.
        const secondaryBodyIds = await getSecondaryBodyIdsCached(realm);
        const response = await withIndexProfile(client, profile => {
            const searchQuery = buildSearchQuery(mergedRequest, secondaryBodyIds, extractedFilters, processedFilters.locations, profile);
            return executeElasticsearchWithRetry(
                () => client.search<SubjectDocument>(searchQuery),
                'Search'
            );
        });

        // Get total hits
        const total = response.hits.total as { value: number; relation: string };
        const totalHits = total.value;

        // Log search session completion with results summary
        logEssential('Search Session Completed', {
            searchId,
            results: {
                totalHits,
                resultCount: response.hits.hits.length,
                took: `${response.took}ms`,
                topScore: response.hits.hits[0]?._score || 0
            }
        });

        const { hits, dropped } = await resolveVisibleHits(
            response.hits.hits,
            'Search',
            // Filter-only searches have no query text; label them so the
            // alert reads sensibly instead of showing an empty string.
            queryText || '(filter-only)',
        );

        // ES's total includes hits we dropped; subtract this page's drops so the
        // count degrades along with the results. Still approximate — other pages
        // may hold more drops, so callers that must not leak the existence of
        // hidden content should withhold the total whenever `dropped` > 0.
        return { hits, total: totalHits - dropped, dropped, derivedFilters, searchId };
    } catch (error) {
        failSearch(error, 'Search', searchFailureContext(request, searchId));
    }
}

/**
 * Hydration: the rows behind a list of ranked ids, in relevance order. Shared
 * by the search and by the related-subjects list, so both surfaces show a
 * subject the same way. `detailed` adds the speaker segments that discussed
 * each subject, for callers that show the debate itself.
 */
async function hydrateSubjectHits(hits: SubjectSearchHit[], detailed: boolean): Promise<SearchResultLight[]> {
    const subjectIds = hits.map(hit => hit.id);

    // Fetch all subjects in a single query
    const subjects = await prisma.subject.findMany({
        where: { id: { in: subjectIds } },
        include: {
            location: true,
            topic: true,
            councilMeeting: {
                include: {
                    city: true,
                    administrativeBody: publicAdministrativeBodyRelation
                }
            },
            introducedBy: {
                include: {
                    roles: roleWithRelationsInclude
                }
            },
            contributions: {
                include: {
                    speaker: {
                        include: {
                            roles: roleWithRelationsInclude
                        }
                    }
                }
            },
            highlights: subjectHighlightsInclude,
            decision: { select: subjectDecisionSelect },
            discussedIn: {
                include: {
                    topic: true
                }
            }
        }
    });

    // Create a map of subjects by ID for efficient lookup
    const subjectMap = new Map(subjects.map(subject => [subject.id, subject]));

    // For detailed results, fetch the speaker segments discussing each subject
    // (segments whose utterances are tagged with the subject via discussionSubjectId)
    const segmentsBySubject = new Map<string, SubjectDiscussionSegment[]>();
    if (detailed && subjectIds.length > 0) {
        const subjectIdSet = new Set(subjectIds);
        const segments = await prisma.speakerSegment.findMany({
            where: {
                utterances: { some: { discussionSubjectId: { in: subjectIds } } },
                // Search is public: no text of a transcript that a reader may not read.
                meeting: TRANSCRIPT_PUBLIC_WHERE,
            },
            include: subjectDiscussionSegmentInclude,
            orderBy: { startTimestamp: 'asc' }
        });
        for (const segment of segments) {
            const discussedSubjectIds = new Set(
                segment.utterances
                    .map(u => u.discussionSubjectId)
                    .filter((id): id is string => id !== null && subjectIdSet.has(id))
            );
            for (const discussedSubjectId of discussedSubjectIds) {
                const list = segmentsBySubject.get(discussedSubjectId);
                if (list) {
                    list.push(segment);
                } else {
                    segmentsBySubject.set(discussedSubjectId, [segment]);
                }
            }
        }
    }

    // Get all location IDs for coordinates query
    const locationIds = subjects
        .map(subject => subject.location?.id)
        .filter((id): id is string => id !== undefined);

    // Fetch all location coordinates in a single query
    const locationCoordinates = await prisma.$queryRaw<Array<{ id: string; x: number; y: number }>>`
        SELECT id, ST_X(coordinates::geometry) as x, ST_Y(coordinates::geometry) as y
        FROM "Location"
        WHERE id = ANY(${locationIds})
        AND type = 'point'
    `;

    // Create a map of location coordinates by ID
    const locationCoordinatesMap = new Map(
        locationCoordinates.map(loc => [loc.id, { x: loc.x, y: loc.y }])
    );

    const results = hits.flatMap(({ id, score, matches }) => {
        const subject = subjectMap.get(id);
        // Retrieval already re-checked every id against the database, so a
        // miss here means the row went away between the two queries. Drop
        // it rather than fail the search over a race.
        if (!subject) return [];

        // Get location coordinates if available
        let locationWithCoordinates = null;
        if (subject.location) {
            const coordinates = locationCoordinatesMap.get(subject.location.id);
            if (coordinates) {
                locationWithCoordinates = {
                    ...subject.location,
                    coordinates
                };
            }
        }

        // Base result with common fields
        const baseResult: SearchResultLight = {
            ...subject,
            location: locationWithCoordinates,
            score,
            matches,
            councilMeeting: subject.councilMeeting,
            votes: [],
            attendance: []
        };

        // If detailed results are requested, add speaker segment text
        if (detailed) {
            const speakerSegments = (segmentsBySubject.get(subject.id) ?? [])
                .filter(segment => {
                    const text = segment.utterances.map(u => u.text).join(' ');
                    const hasPerson = segment.speakerTag?.person != null;
                    const hasRoles = Array.isArray(segment.speakerTag?.person?.roles);
                    return text.length >= 100 && hasPerson && hasRoles;
                })
                .map(segment => ({
                    id: segment.id,
                    startTimestamp: segment.startTimestamp,
                    endTimestamp: segment.endTimestamp,
                    meeting: segment.meeting,
                    person: segment.speakerTag?.person || null,
                    text: segment.utterances.map(u => u.text).join(' '),
                    summary: segment.summary ? { text: segment.summary.text } : null
                }));

            return [{
                ...baseResult,
                speakerSegments,
                context: subject.context
            } as SearchResultDetailed];
        }

        return [baseResult];
    });
    return results;
}

/**
 * Search, hydrated into full subject rows.
 *
 * A caller that serves the public passes `admitPublicSearch` (./admission.ts)
 * first, and searches with the request and the options it gives back: the
 * `search()` Server Action in ./index.ts and POST /api/search do. Both pass the
 * request-scoped realm resolver; server-side callers that hold their own realm
 * context (the MCP tool handlers, which run outside a request scope) pass the
 * realm itself. A caller that wants a lighter shape than `SearchResultLight`
 * should use `searchSubjectsInRealm` and hydrate the ids its own way.
 */
export async function searchInRealm(
    request: SearchRequest,
    realmSource: RealmSource,
    options?: SearchOptions
): Promise<SearchResponse> {
    const { hits, total, dropped, derivedFilters, searchId } = await searchSubjectsInRealm(request, realmSource, options);
    if (hits.length === 0) return { results: [], total, dropped, derivedFilters };

    try {
        const results = await hydrateSubjectHits(hits, request.config?.detailed ?? false);

        return { results, total, dropped, derivedFilters };
    } catch (error) {
        failSearch(error, 'Search', searchFailureContext(request, searchId));
    }
}

/**
 * How long a subject's related-subjects answer may go stale.
 *
 * The tags below cover the events the code can name: a meeting of the scope
 * released, deleted or reprocessed, a subject edited, a municipality's status
 * or realm changed. The window covers what they cannot, such as index drift,
 * and is the ceiling when a realm has more municipalities than one entry can
 * carry tags for. Expiry is lazy — the first visitor after the deadline pays
 * for the query — so a shorter window raises the inference cost in proportion.
 */
const RELATED_CACHE_TTL_SECONDS = 86400;

/** Next's ceiling on tags per cache entry. */
const MAX_CACHE_TAGS = 128;

/**
 * The tags a related-subjects entry carries, so the events that change the
 * answer revalidate it instead of waiting for the TTL:
 * - `cities:all`: a municipality's status or realm changes, which changes
 *   the city set the query is capped to, or a body changes tier, which
 *   changes the secondary bodies the query reads (getSecondaryBodyIdsCached).
 * - `city:{id}:meeting:{id}`: the seed itself is renamed or regenerated.
 * - `city:{id}:meetings` for every municipality of the scope: a meeting
 *   there is released, unreleased, deleted or reprocessed, so a neighbour
 *   appears or disappears. As many as fit under Next's limit; the TTL
 *   covers the rest.
 */
function relatedCacheTags(seed: RelatedSubjectSeed, scopeCityIds: string[]): string[] {
    const fixed = ['cities:all', `city:${seed.cityId}:meeting:${seed.councilMeetingId}`];
    const perCity = scopeCityIds.map(id => `city:${id}:meetings`);
    return [...fixed, ...perCity.slice(0, MAX_CACHE_TAGS - fixed.length)];
}

/**
 * The parts of the answer that no tag can invalidate: the floor and the page
 * size, and the index itself, which is rebuilt under an alias without a
 * deploy. The key carries the concrete index behind the alias and the floor
 * resolved for it (see resolveIndexProfile), so a rebuild retires every entry
 * written against the old index, where the alias name would have kept them.
 */
function relatedCacheKey(seed: RelatedSubjectSeed, scope: RelatedScope, realm: Realm, profile: IndexProfile): string[] {
    // The seed's tier decides which bodies the query spans (see relatedTierFilters).
    return ['subject', seed.id, 'related', scope, realm, seed.tier, String(profile.relatedMinSimilarity), String(RELATED_SUBJECTS_SIZE), profile.index];
}

/**
 * The subjects most similar to one subject, hydrated into the search's row
 * shape. `city` stays inside the subject's authority, `other` looks at the
 * other authorities of the realm. For a municipal subject those are the other
 * municipalities: the page reads "Άλλοι δήμοι" over them, and a regional
 * council is not one. For a regional subject they are every other authority,
 * under "Αλλού".
 *
 * Reuses the search's tenant cap, retry, visibility re-check and hydration,
 * and none of its query text handling: there is no typed query to log, and
 * no prose to read filters out of. A seed outside the realm — a subject id
 * from another tenant — relates to nothing, rather than reaching across.
 */
export async function searchRelatedSubjectsInRealm(
    seed: RelatedSubjectSeed,
    scope: RelatedScope,
    realmSource: RealmSource,
): Promise<SearchResultLight[]> {
    try {
        const realm = typeof realmSource === 'function' ? await realmSource() : realmSource;
        const realmCities = await getListedCitiesCached(realm);
        const seedCity = realmCities.find(city => city.id === seed.cityId);
        if (!seedCity) return [];
        const realmCityIds = realmCities
            .filter(city => isRegion(seedCity) || !isRegion(city))
            .map(city => city.id);

        // The `other` scope of a realm with no other authority to look at. The empty city
        // filter would match nothing anyway, but only after the index has
        // embedded the title, which is the cost this function exists to spend
        // carefully.
        const scopeCityIds = relatedScopeCityIds(seed, scope, realmCityIds);
        if (scopeCityIds.length === 0) return [];

        // The query embeds the title with a hosted model on every call, which
        // is the one cost in this function. Only the index's answer is cached
        // — a handful of ids and scores — and the realm is part of the key
        // because the city set the query is capped to differs per realm. The
        // visibility re-check and the hydration below run on every request,
        // so a neighbour that is unpublished after the entry was written
        // still drops out on the next visit.
        const esHits = await withIndexProfile(client, profile => createCache(
            async () => {
                const secondaryBodyIds = await getSecondaryBodyIdsCached(realm);
                const response = await executeElasticsearchWithRetry(
                    () => client.search<SubjectDocument>(buildRelatedSubjectsQuery(seed, scope, realmCityIds, secondaryBodyIds, profile)),
                    'Related subjects'
                );
                return response.hits.hits.map(hit => ({ _score: hit._score, _source: hit._source }));
            },
            relatedCacheKey(seed, scope, realm, profile),
            { tags: relatedCacheTags(seed, scopeCityIds), revalidate: RELATED_CACHE_TTL_SECONDS },
        )());
        const { hits } = await resolveVisibleHits(esHits, 'Related subjects', seed.name);
        if (hits.length === 0) return [];
        return await hydrateSubjectHits(hits, false);
    } catch (error) {
        failSearch(error, 'Related subjects', { query: seed.name, subjectId: seed.id, cityId: seed.cityId, scope });
    }
}
