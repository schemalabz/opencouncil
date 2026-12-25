import type { estypes } from '@elastic/elasticsearch';
import { AdministrativeBodyType, AuthorityType, City, CouncilMeeting } from "@prisma/client";
import type { PublicAdministrativeBody } from "@/lib/db/types";
import type { TierScope } from "@/lib/utils/bodyTier";
import { MATCH_FIELDS } from "./constants";
import { SubjectWithRelations } from "@/lib/db/subject";
import { SegmentWithRelations } from "@/lib/db/speakerSegments";

/**
 * One Elasticsearch query clause.
 *
 * From @elastic/elasticsearch 9.5, `estypes.QueryDslQueryContainer` is an
 * `ExactlyOne<...>` union over optional keys, so the type also includes
 * `undefined`. A clause that we build or read from a clause list is never
 * undefined. Use this type for those clauses.
 */
export type QueryContainer = NonNullable<estypes.QueryDslQueryContainer>;

// Search configuration
export type SearchConfig = {
    enableSemanticSearch?: boolean;
    /** Read city, date and location filters out of the query text with a model,
     *  for callers whose whole query is one free-text box. On by default.
     *  Turn it off when the caller already knows its filters: the derivation
     *  costs a model call, plus a geocode for every candidate city when the
     *  query names a place. */
    extractFilters?: boolean;
    /** Similarity cutoff (normalized cosine, 0-1) for the semantic fallback.
     *  See DEFAULT_SEMANTIC_MIN_SCORE. */
    semanticMinScore?: number;
    /** Ask Elasticsearch to mark the matched spans in `name`/`description`, so
     *  the UI can emphasize them. Costs a whole-field copy of both fields per
     *  hit in the response. Only the in-app search page sets it. */
    enableHighlights?: boolean;
    size?: number;
    from?: number;
    detailed?: boolean; // Whether to return detailed results
};

// Location type for search
export type Location = {
    point: {
        lat: number;
        lng: number;
    };
    /** Radius in METRES. The name carries the unit because the producers
     *  (the API, resolveLocationCoordinates) and the consumer
     *  (buildLocationClause) sit in different files; an unlabelled `radius`
     *  once let the consumer read metres as kilometres. */
    radiusMeters: number;
};

/**
 * Which municipalities a subject's related subjects come from: its own
 * (`city`), or every other municipality of the realm (`other`). "All" is not
 * a scope on purpose: measured on the production index, the closest matches
 * across the realm are mostly the home municipality's own subjects again, so
 * a second level that included them showed the reader nothing new.
 */
export type RelatedScope = 'city' | 'other';

// Search request type
export type SearchRequest = {
    /** Free-text query. When omitted/empty, the search is filter-only: results
     *  match the filters below and are sorted by meeting date (newest first). */
    query?: string;
    cityIds?: string[];
    /** Keep the cities of these kinds of authority (municipality, region). It
     *  narrows the realm's list, the caller's `cityIds` and a city read out of
     *  the query text. The index holds no such field: the search turns the
     *  kinds into a list of city ids, as it does for the realm. */
    authorityTypes?: AuthorityType[];
    personIds?: string[];
    partyIds?: string[];
    /** Which tiers of body (see BodyScope). Absent, the primary tier. */
    tier?: TierScope;
    /** Named administrative bodies of the meeting a subject belongs to, in any tier. */
    administrativeBodyIds?: string[];
    /** Every administrative body of these types, inside the tier (every committee, for example). */
    administrativeBodyTypes?: AdministrativeBodyType[];
    topicIds?: string[];
    dateRange?: {
        start: string;
        end: string;
    };
    /** The window to search when neither the caller nor the query text names a
     *  period: the map's quick-range pill. Unlike `dateRange` it yields to a
     *  period read out of the text, which the caller then shows as a derived
     *  filter, so the pill never hides a period the reader typed. */
    fallbackDateRange?: {
        start: string;
        end: string;
    };
    /** A hard geographic filter: only subjects pinned within the radius match,
     *  and a subject without a location pin never matches. Places read out of
     *  the query text are not set here: the search keeps those to itself and
     *  uses them only as a proximity boost. */
    location?: Location;
    config?: SearchConfig;
};

/** Whole-field copies of the matched fields, with the matched spans wrapped in
 *  MATCH_START/MATCH_END. A field is absent when nothing in it matched, and the
 *  whole object is absent unless `config.enableHighlights` asked for markup.
 *
 *  The text is Elasticsearch's indexed copy, so it can lag the database row
 *  between an edit and the next reindex. */
export type SearchMatches = Partial<Record<(typeof MATCH_FIELDS)[number], string>>;

// Lightweight search result
export type SearchResultLight = SubjectWithRelations & {
    score: number;
    matches?: SearchMatches;
    councilMeeting: CouncilMeeting & {
        city: City;
        administrativeBody: PublicAdministrativeBody | null;
    };
};

// Detailed search result with speaker segment text
export type SearchResultDetailed = SearchResultLight & {
    speakerSegments: SegmentWithRelations[];
    context?: string;
};

/**
 * The filters the search read out of the query text, because the caller had not
 * set them. Empty when extraction is off, or when it found nothing.
 *
 * A caller that shows filters on screen must show these too. Extraction that
 * narrows a search invisibly leaves the results disagreeing with the controls
 * next to them, and the reader has nothing to correct.
 */
export type DerivedFilters = {
    cityIds?: string[];
    dateRange?: { start: string; end: string };
    locations?: Location[];
};

/**
 * Where a search came from: which entry point, and whether a program sent
 * it. It goes in the log line of every search, so a rise in traffic can be
 * traced to its source. The user agent and the address are not here: the
 * request record of the same trace holds them. `automated` is false on the
 * API and the MCP server, where a program is the expected caller.
 */
export type SearchOrigin = {
    surface: 'page' | 'api' | 'map' | 'mcp';
    automated: boolean;
};

/** What a caller says about a search besides the search itself. */
export type SearchOptions = {
    /** Leave the query out of the record of what people look for. */
    skipQueryLog?: boolean;
    /** The id that the page gave the search. See searchSubjectsInRealm. */
    searchId?: string;
    origin?: SearchOrigin;
    /** The cap of the client on paid readings of a query. See extractFilters. */
    claimReading?: () => Promise<boolean>;
};

// Search response type
export type SearchResponse = {
    results: SearchResultLight[] | SearchResultDetailed[];
    /** ES total minus this page's drops — approximate while the index is stale
     *  (other pages may hold more drops). See `dropped`. */
    total: number;
    /** Hits ES returned for this page that hydration dropped (orphaned, stale
     *  unreleased, or source-less). When > 0, `total` may still count hidden
     *  matches on other pages — callers that must not leak the existence of
     *  non-public content should omit the total instead of reporting it. */
    dropped: number;
    /** What the query text supplied that the caller had not. See DerivedFilters. */
    derivedFilters: DerivedFilters;
    /** Set by the search() Server Action when the client is past its cap: the
     *  search did not run, and the results are empty for that reason. A value
     *  and not a throw, because every error a Server Action throws alerts the
     *  team, and one script would then send an alert per request. */
    limited?: { retryAfterMs: number };
};

// Extracted filters from query
export interface ExtractedFilters {
    cityIds: string[] | null;
    dateRange: {
        start: string;
        end: string;
    } | null;
    locationName: string | null;
}

// Elasticsearch document type
export interface SubjectDocument {
    id: string;
    name: string;
    description: string;
    location_text: string;
}
