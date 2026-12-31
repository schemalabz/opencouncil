import * as z from 'zod';
import { latitude, longitude } from './primitives';
import { isIsoDateOrDateTime, isoUtcDateTime } from './dates';
import { administrativeBodyTypeSchema, TIER_SCOPE_RULE, tierScopeSchema } from './administrativeBody';
import type { Location, SearchConfig, SearchRequest } from '@/lib/search/types';
import { jsonPageFields, MAX_LIST_LIMIT } from './listQuery';

/** The id a page gives a search: the id of the SearchQuery row that records it. */
export const searchIdSchema = z.uuid();

/**
 * A point and a radius in metres: the search's Location. The public API, the
 * search() Server Action and the response spec share it, so a point the
 * Elasticsearch geo query would reject cannot reach it from any of them.
 */
export const searchLocationSchema = z.strictObject({
    point: z.strictObject({
        lat: latitude,
        lng: longitude
    }),
    radiusMeters: z.number().positive().max(100_000)
}) satisfies z.ZodType<Location>;

/** The longest search text. Far above any question; it bounds what goes to the index and to the embedding model. */
export const MAX_SEARCH_QUERY_LENGTH = 1000;

/**
 * A query longer than this is not a question to read filters out of: a
 * person types a few words. It bounds the text that reaches the model.
 */
export const MAX_EXTRACTION_QUERY_LENGTH = 300;

/** Elasticsearch refuses a page that ends past this many results (index.max_result_window). */
export const MAX_RESULT_WINDOW = 10_000;

const actionIds = z.array(z.string()).optional();
const actionDate = z.string().refine(isIsoDateOrDateTime);
const actionDateRange = z.object({ start: actionDate, end: actionDate }).optional();

/**
 * The request of the search() Server Action. The caller is a browser, or a
 * script that sends anything. A `query` or a `config.size` of another type is
 * read as absent. search() bounds the size, and the end of the page.
 *
 * The schema removes a field that it does not know, and a lost filter widens
 * the search in silence. The two `satisfies` make a new field of the request
 * a type error here until the schema has it.
 */
export const searchActionRequestSchema = z.object({
    query: z.string().optional().catch(undefined),
    cityIds: actionIds,
    personIds: actionIds,
    partyIds: actionIds,
    tier: tierScopeSchema.optional(),
    administrativeBodyIds: actionIds,
    administrativeBodyTypes: z.array(administrativeBodyTypeSchema).optional(),
    topicIds: actionIds,
    dateRange: actionDateRange,
    fallbackDateRange: actionDateRange,
    location: searchLocationSchema.optional(),
    config: z.object({
        enableSemanticSearch: z.boolean().optional(),
        extractFilters: z.boolean().optional(),
        semanticMinScore: z.number().min(0).max(1).optional(),
        enableHighlights: z.boolean().optional(),
        size: z.union([z.number(), z.string()]).optional().catch(undefined),
        from: z.number().int().min(0).optional(),
        detailed: z.boolean().optional(),
    } satisfies Record<keyof SearchConfig, z.ZodType>).optional(),
} satisfies Record<keyof SearchRequest, z.ZodType>);

// Strict at every level: a key the API does not take is a 400. Stripped
// silently, a filter under an old name (`adminBodyTypes`) or a point spelled
// `lon` would widen the search and still answer 200.
export const searchRequestSchema = z.strictObject({
    query: z.string().min(1).max(MAX_SEARCH_QUERY_LENGTH),
    cityIds: z.array(z.string()).optional(),
    personIds: z.array(z.string()).optional(),
    partyIds: z.array(z.string()).optional(),
    tier: tierScopeSchema.optional()
        .describe(`Which tiers of body: ${TIER_SCOPE_RULE}`),
    administrativeBodyIds: z.array(z.string()).optional()
        .describe('Keep subjects from meetings of these administrative bodies, in any tier. With `administrativeBodyTypes` also set, a subject must match both'),
    administrativeBodyTypes: z.array(administrativeBodyTypeSchema).optional()
        .describe('Keep subjects from meetings of administrative bodies of these types, inside the tier'),
    topicIds: z.array(z.string()).optional(),
    dateRange: z.strictObject({
        start: isoUtcDateTime(),
        end: isoUtcDateTime(),
    }).optional(),
    location: searchLocationSchema
        .extend({ radiusMeters: searchLocationSchema.shape.radiusMeters.default(5_000) })
        .optional()
        .describe('Restrict to subjects pinned within `radiusMeters` (metres) of `point`. A subject without a location pin does not match'),
    extractFilters: z.boolean().default(true)
        .describe('Read the query text for filters the request did not set: a municipality, a period, a place. '
            + 'Set it to false when the request already holds its filters, or when the query is not a question '
            + '(a title, a keyword). The reading is best effort: it has a limit per client per hour and per day, and a '
            + 'limit per day for all clients together. Past a limit the search runs on the query text alone, with '
            + 'empty `derivedFilters`. A query longer than '
            + `${MAX_EXTRACTION_QUERY_LENGTH} characters is not read either`),
    page: jsonPageFields.page.default(1),
    pageSize: jsonPageFields.pageSize.max(MAX_LIST_LIMIT).default(10),
    detailed: z.boolean().default(false)
});
