import { format, isValid, parseISO } from "date-fns";
import { toAuthorityType } from "@/lib/utils/authority";

/** Filter state, exactly as it is carried in the URL. */
export type SearchFilterParams = {
    cityId?: string;
    /** `municipality` or `region`: every authority of one kind. A picked city replaces it. */
    authorityType?: string;
    partyId?: string;
    personId?: string;
    adminBodyType?: string;
    adminBodyId?: string;
    /** `all` when the type above has a secondary body (#829): a type narrows inside the tier. */
    tier?: string;
    /** Comma-separated topic ids. */
    topicIds?: string;
    /** yyyy-MM-dd. */
    dateFrom?: string;
    dateTo?: string;
};

export type FilterPatch = Partial<Record<keyof SearchFilterParams, string | undefined>>;

/**
 * A filter the search read out of the query text, rather than the reader
 * setting it. The search can also derive a location, but there is no location
 * filter on this page to show it on, so only these two are tracked.
 *
 * They live in the URL beside the filters themselves, so a shared link carries
 * the provenance, and so the page can tell a filter the previous query supplied
 * (drop it, the next query derives its own) from one the reader chose (keep it).
 */
export type DerivedFilterKey = "city" | "date";

/** The URL param carrying the derived keys, beside the filters they mark. */
export const DERIVED_FILTER_PARAM = "derived";

/** The filter params each derived key owns. */
export const DERIVED_FILTER_PARAMS: Record<DerivedFilterKey, (keyof SearchFilterParams)[]> = {
    city: ["cityId"],
    date: ["dateFrom", "dateTo"],
};

const DERIVED_FILTER_KEYS = Object.keys(DERIVED_FILTER_PARAMS) as DerivedFilterKey[];

/** Read the `derived` param, ignoring anything a hand-edited URL invented. */
export function parseDerivedKeys(value: string | null | undefined): DerivedFilterKey[] {
    if (!value) return [];
    return value
        .split(",")
        .filter((key): key is DerivedFilterKey => DERIVED_FILTER_KEYS.includes(key as DerivedFilterKey));
}

/** The `derived` param for these keys, or undefined when there are none to mark. */
export function serializeDerivedKeys(keys: DerivedFilterKey[]): string | undefined {
    return keys.length > 0 ? keys.join(",") : undefined;
}

/**
 * The URL param of a query that is not a question: a subject's title, which
 * the page did not get from the search box. The page searches for the text
 * as it is and does not read it for filters. Reading a title costs a model
 * call for nothing, and it can narrow the search to a municipality or a
 * period that the title happens to name. The param belongs to that query:
 * the page drops it when the reader types another.
 */
export const LITERAL_QUERY_PARAM = "literal";

/** The filter params, in the order a /search link spells them. */
const SEARCH_FILTER_KEYS = [
    "cityId", "authorityType", "partyId", "personId", "adminBodyType", "adminBodyId", "tier", "topicIds", "dateFrom", "dateTo",
] as const;

/**
 * A /search link for a query and a set of filters.
 *
 * Every entry point built this string by hand, and none of them agreed on which
 * params exist — the header sent a query and a city, the party page a query and
 * a party, the landing sent nothing at all. Handing a search on from one
 * surface to another needs one answer to that, so this is it.
 *
 * `literal` marks the query as a text to search for as it is; see
 * LITERAL_QUERY_PARAM.
 */
export function buildSearchHref(params: SearchFilterParams & { query?: string; literal?: boolean }): string {
    const search = new URLSearchParams();
    const query = params.query?.trim();
    if (query) search.set("query", query);
    for (const key of SEARCH_FILTER_KEYS) {
        const value = params[key];
        if (value) search.set(key, value);
    }
    if (query && params.literal) search.set(LITERAL_QUERY_PARAM, "1");
    const qs = search.toString();
    return qs ? `/search?${qs}` : "/search";
}

/** Whether any filter is currently set — drives the filter button's active (dot) state. */
export function hasActiveSearchFilters(filters: SearchFilterParams): boolean {
    // The kind reads as the search reads it: a value that is no kind filters nothing.
    return Boolean(
        filters.cityId || toAuthorityType(filters.authorityType) || filters.partyId || filters.personId ||
        filters.adminBodyType || filters.adminBodyId ||
        filters.topicIds || filters.dateFrom
    );
}

/**
 * The date filter travels in the URL as a bare calendar day (`yyyy-MM-dd`) with
 * no timezone, which is what the user picked off a calendar. The three helpers
 * below are the only places that convert it, so writing, reading and querying
 * all agree on which day that string names.
 *
 * The rule: a calendar day is LOCAL. `parseISO` honours that; `new Date(str)`
 * does not — the language spec reads a date-only string as UTC midnight, so
 * anywhere west of Greenwich the value read back is the previous day. Writing
 * with `format()` (local) and reading with `new Date()` (UTC) shifts the date
 * one day earlier on every round trip for those users.
 */
const FILTER_DATE_FORMAT = "yyyy-MM-dd";

/** Parse a `yyyy-MM-dd` filter param as local midnight of that calendar day. */
export function parseFilterDate(value: string | undefined): Date | undefined {
    if (!value) return undefined;
    const date = parseISO(value);
    return isValid(date) ? date : undefined;
}

/** Format a date picked off the calendar into the URL's calendar-day form. */
export function formatFilterDate(date: Date): string {
    return format(date, FILTER_DATE_FORMAT);
}

/**
 * The calendar days `[dateFrom, dateTo]` as the search's date range. An open
 * end repeats the start, so a half-picked range means that single day.
 *
 * The range stays two days. The search reads them in the time zone of the
 * searched city (resolveSearchDayRange), not in the zone of the browser: a
 * meeting held at 21:00 Athens time on the last day of the range is already
 * the next day in UTC, and in a browser west of Athens too.
 *
 * The two days are ordered before use. The picker cannot produce an end before
 * a start, but a hand-edited URL can, and passing that straight through built a
 * reversed range that matched nothing while the pill still read as a period —
 * zero results with nothing on screen to explain them.
 */
export function filterDateRange(
    dateFrom: string | undefined,
    dateTo: string | undefined
): { start: string; end: string } | undefined {
    const from = parseFilterDate(dateFrom);
    if (!from) return undefined;
    const to = parseFilterDate(dateTo) ?? from;
    const [earlier, later] = from <= to ? [from, to] : [to, from];
    return {
        start: formatFilterDate(earlier),
        end: formatFilterDate(later),
    };
}
