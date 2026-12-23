import * as z from 'zod';
import { Realm, type AuthorityType, type City } from '@prisma/client';
import { ExtractedFilters } from './types';
import { aiChat } from '@/lib/ai';
import { getCities, getCity } from '@/lib/db/cities';
import { cityListTags } from '@/lib/db/cityListing';
import { getCityAuthoritiesInRealm } from '@/lib/db/cityAuthority';
import type { CityAuthority } from '@/lib/db/types';
import { isRegion } from '@/lib/utils/authority';
import { placeAutocomplete, placeDetails } from '@/lib/google/geo';
import { isRefusedLookup, placeFrom, suggestionsFrom } from '@/lib/google/placesShape';
import { calculateGeometryBounds } from '@/lib/geo';
import { createCache } from '@/lib/cache/index';
import { getRealmGeocoding } from '@/lib/realm';
import { claimSharedBudget, type SharedBudget } from '@/lib/rate-limit/publicWork';
import { Location } from './types';
import { isoDateOrDateTime } from '@/lib/zod-schemas/dates';

// Radius of the proximity boost applied to subjects pinned near an AI-extracted
// location (see buildLocationClauses).
//
// Sized to the scale of what `locationName` actually holds: the extraction
// prompt asks for a single place name and gives landmark examples ("Πλατεία
// Συντάγματος", "Εθνικός Κήπος"), and the municipality is already handled by
// the separate cityIds filter, so the value is always a sub-city feature — a
// square, a park, a street, a neighbourhood.
//
// 2km is the radius the landing page's address search already uses for the same
// job (ADDRESS_RADIUS_KM in useFilteredSubjects.ts); the MCP list_nearby_subjects
// tool defaults to 1km. Not imported from either: one is a client UI hook and
// the other a tool default, so they are free to diverge from search ranking.
//
// This replaces the 40km radius of the address lookups (NEAR_RADIUS_METERS in
// src/lib/google/geo.ts), which was copied here once and which is a
// Google Places geocoding bias — a different job. At 40km the boost covered the
// whole Attica basin, so nearly every pinned subject in an Attica city received
// it and proximity did not discriminate.
const LOCATION_BOOST_RADIUS_METERS = 2000;

/**
 * Extraction sits in front of every text search, so its latency is the reader's
 * latency. The task is small and mechanical — read a short query against a
 * fixed city list and answer with a JSON object of at most three fields — so it
 * runs on the fastest model rather than the one the rest of the app defaults to.
 *
 * The output is a handful of tokens; the cap only bounds a runaway response,
 * which the schema would reject as malformed anyway.
 */
const EXTRACTION_MODEL = 'claude-haiku-4-5';
const EXTRACTION_MAX_TOKENS = 512;

/**
 * Reading a query costs a model call, and a place in it costs Google lookups.
 * The same text gives the same reading, so each is paid for once and then
 * served from the cache: a crawler that walks one link per subject, or a
 * client that repeats a query, pays nothing after the first time.
 *
 * The reading holds for a day, because the prompt carries today's date and
 * "last month" means another period tomorrow. A place keeps its point far
 * longer; 30 days matches the signup's reverse geocode. Both live in the
 * Next cache, whose namespace changes with each build, so a deploy starts
 * them again.
 */
const EXTRACTION_CACHE_SECONDS = 24 * 60 * 60;
const PLACE_CACHE_SECONDS = 30 * 24 * 60 * 60;

/** One spelling of a text for a cache key: the same words in other case or spacing are the same query. */
function cacheText(text: string): string {
    return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * A ceiling of this work refused it (src/lib/rate-limit/publicWork.ts): the
 * shared budget is spent, or the client is past its own cap. Thrown from
 * inside the cached functions, so the refusal is not cached and the work
 * resumes when the window ends. The search goes on without it.
 */
export class SearchBudgetSpentError extends Error {
    constructor(readonly budget: SharedBudget, readonly refusedBy: 'shared budget' | 'client cap' = 'shared budget') {
        super(refusedBy === 'client cap'
            ? `The client is past its cap on ${budget}`
            : `The ${budget} budget is spent`);
        this.name = 'SearchBudgetSpentError';
    }
}

async function spend(budget: SharedBudget): Promise<void> {
    if (!(await claimSharedBudget(budget)).ok) throw new SearchBudgetSpentError(budget);
}

const isBudgetRefusal = (error: unknown) => error instanceof SearchBudgetSpentError;

/**
 * A reading that is good for this search and not worth keeping: the model
 * answered with a wrong shape, and what could be saved of it is in
 * `filters`. Thrown from inside the cached function, because a returned
 * value is kept, and a bad answer would then stand for every reader of the
 * query until the day ends.
 */
class UnstoredReading extends Error {
    constructor(readonly filters: ExtractedFilters) {
        super('The model answered the filter extraction with a wrong shape');
        this.name = 'UnstoredReading';
    }
}

// Define the system prompt for filter extraction
const FILTER_EXTRACTION_PROMPT = `Εξαγωγή Φίλτρων Αναζήτησης

Είστε ένας βοηθός εξαγωγής φίλτρων. Η δουλειά σας είναι να αναλύετε ερωτήσεις αναζήτησης και να εξάγετε σχετικά φίλτρα.
Επιστρέψτε ΜΟΝΟ ένα αντικείμενο JSON με την ακόλουθη δομή:
{
    "cityIds": string[] | null,
    "dateRange": { start: string, end: string } | null,
    "locationName": string | null
}

Κανόνες:
1. Συμπεριλάβετε μόνο φίλτρα που αναφέρονται ρητά ή σιωπηρά στην ερώτηση
2. Για ημερομηνίες, χρησιμοποιήστε μορφή ISO 8601
3. Για τα IDs των πόλεων, χρησιμοποιήστε τα ακριβή IDs από τη λίστα πόλεων
4. Για τοποθεσίες, εξάγετε μόνο το όνομα της τοποθεσίας (π.χ., "Πλατεία Συντάγματος", "Εθνικός Κήπος")
5. Επιστρέψτε null (όχι undefined) για οποιοδήποτε φίλτρο δεν βρέθηκε
6. Σημερινή ημερομηνία: {{TODAY_DATE}}{{REGION_RULE}}

Διαθέσιμες πόλεις:
{{CITIES_LIST}}`;

/**
 * The rule for a list that holds a region. A region has the name of an area
 * ("Αττική"), and a reader who writes the area means the place, not the
 * authority: "πάρκα στην Αττική" asks about the municipalities there. So the
 * region is a filter only when the query names the authority. The area is no
 * place for the proximity boost either: it has no point.
 *
 * The prompt of a realm with no public region does not carry this rule, and
 * its city lines keep the short form: see filterExtractionPrompt.
 */
const REGION_RULE = `
7. Η λίστα έχει δήμους και περιφέρειες. Κάθε γραμμή γράφει το είδος και το επίσημο όνομα του φορέα.
   - Επιλέξτε περιφέρεια ΜΟΝΟ όταν η ερώτηση ονομάζει την ίδια την περιφέρεια ως φορέα ή ένα όργανό της (π.χ. "Περιφέρεια Αττικής", "περιφερειακό συμβούλιο Αττικής", "περιφερειάρχης Αττικής").
   - Όταν η ερώτηση ονομάζει την περιφέρεια, μην επιλέγετε δήμους που βρίσκονται στην περιοχή της (π.χ. η "Περιφέρεια Αττικής" δεν επιλέγει τον Δήμο Αθηναίων).
   - Το σκέτο γεωγραφικό όνομα μιας περιφέρειας (π.χ. "στην Αττική", "Κρήτη") δεν επιλέγει κανέναν φορέα και δεν είναι τοποθεσία: επιστρέψτε null στο cityIds και null στο locationName για αυτό.
   - Ο κανόνας αυτός αφορά μόνο το όνομα ολόκληρης της περιφέρειας. Συνοικίες, οδοί, πλατείες και άλλα σημεία μένουν τοποθεσίες όπως στον κανόνα 4, ακόμη και όταν το όνομά τους έχει το όνομα ή τη λέξη μιας περιφέρειας (π.χ. "Κυψέλη", "Αττική Οδός", "πλατεία Αττικής", "περιφερειακή οδός Υμηττού").
   - Όταν η ερώτηση ονομάζει δήμο (π.χ. "Δήμος Αθηναίων", "στην Αθήνα"), μην επιλέγετε την περιφέρεια στην οποία ανήκει.`;

/** The word of the prompt for each kind of authority. The prompt is in Greek for every realm. */
const AUTHORITY_WORD = { municipality: 'δήμος', region: 'περιφέρεια' } as const satisfies Record<AuthorityType, string>;

/** Every filter absent. The neutral result of the extraction step. */
export const NO_EXTRACTED_FILTERS: ExtractedFilters = {
    cityIds: null,
    dateRange: null,
    locationName: null,
};

/**
 * Validates the model's JSON against the shape the prompt asks for.
 *
 * `aiChat` parses the response and casts it, so before this schema the
 * `ExtractedFilters` type stated what the prompt REQUESTS, not what arrives. A
 * field of the wrong type used to be inert, because every consumer only tested
 * it for truthiness. It is not inert any more: buildSearchQuery reads
 * locationName as a string (spellingsOf calls String.replace on it), so an
 * array there throws. That call sits OUTSIDE the two try/catch blocks in
 * src/lib/search/index.ts that keep a failed extraction non-fatal, so one bad
 * field returned a 500 for a query the lexical clauses could answer.
 *
 * Each field catches on its own, so a malformed field drops to null and the
 * rest of the extraction survives. The outer catch covers a response that is
 * not an object at all.
 */
/**
 * A date Elasticsearch and the filter pills can both read back. The
 * `meeting_date` mapping has the default format, which reads ISO 8601 only.
 * Elasticsearch reads a date-time without a zone as UTC, so such a value is
 * not ambiguous here.
 */
const parsableDate = isoDateOrDateTime({ zoneless: true });

const extractedFiltersShape = {
    cityIds: z.array(z.string()).nullable(),
    // Both bounds go straight into the Elasticsearch `meeting_date` range, so a
    // string the model invented has to be rejected here or it narrows the search
    // to a period nobody asked for — silently, since a range no date filter can
    // parse never reaches a pill either.
    dateRange: z.object({ start: parsableDate, end: parsableDate }).nullable(),
    locationName: z.string().nullable(),
};

/** The shape the prompt asks for, with no repair: an answer that passes is safe to keep. */
const wellFormedFiltersSchema = z.object(extractedFiltersShape);

// The same shape with repair. The `.catch(null)` on a field turns a bad value
// into no filter, which is what "extraction is advisory" is supposed to mean.
const extractedFiltersSchema = z.object({
    cityIds: extractedFiltersShape.cityIds.catch(null),
    dateRange: extractedFiltersShape.dateRange.catch(null),
    locationName: extractedFiltersShape.locationName.catch(null),
}).catch(NO_EXTRACTED_FILTERS);

// Get cities for the prompt. Realm-scoped: a city the search cannot return is a
// city the model must not be able to name, or it answers "Παρίσι" on
// opencouncil.gr with a filter that empties the results.
type CityForPrompt = Pick<City, 'id' | 'name' | 'name_en' | 'name_municipality' | 'authorityType'>;

async function getCitiesForPrompt(realm: Realm): Promise<CityForPrompt[]> {
    const cities = await getCities({}, realm);
    return cities.map(city => ({
        id: city.id,
        name: city.name,
        name_en: city.name_en,
        name_municipality: city.name_municipality,
        authorityType: city.authorityType,
    }));
}

/**
 * The system prompt for a list of cities. While the realm has no public
 * region, the prompt is the one from before regions, to the byte: a line
 * holds the two short names and the id, and there is no rule about regions.
 * With a region in the list, each line also names the kind of the authority
 * and its official name ("Περιφέρεια Αττικής"), which is what the query must
 * name to select a region.
 */
export function filterExtractionPrompt(cities: CityForPrompt[], today: string): string {
    const hasRegion = cities.some(isRegion);
    const citiesList = cities.map(city => hasRegion
        ? `- ${city.name} (${city.name_en}) [${AUTHORITY_WORD[city.authorityType]}, επίσημο όνομα: ${city.name_municipality}]: ${city.id}`
        : `- ${city.name} (${city.name_en}): ${city.id}`
    ).join('\n');

    return FILTER_EXTRACTION_PROMPT
        .replace('{{CITIES_LIST}}', citiesList)
        .replace('{{REGION_RULE}}', hasRegion ? REGION_RULE : '')
        .replace('{{TODAY_DATE}}', today);
}

/**
 * Extract filters using AI. Cached per realm, day and query text; see
 * EXTRACTION_CACHE_SECONDS.
 *
 * `claimReading` is the cap of the client that asked, from the admission of
 * the search. It runs on a cache miss only, so a client pays for the
 * readings that cost something and not for the ones another reader already
 * paid for. False means that the client is past its cap.
 */
export async function extractFilters(
    query: string,
    realm: Realm,
    claimReading?: () => Promise<boolean>,
): Promise<ExtractedFilters> {
    // Get today's date in ISO format
    const today = new Date().toISOString().split('T')[0];
    try {
        return await createCache(
            () => readFiltersFromQuery(query, realm, today, claimReading),
            ['search', 'extractedFilters', realm, today, cacheText(query)],
            // The key holds the text that the reader wrote, so the log names the cache without it.
            // A bad answer is expected too: the line below logs it, without
            // the filters, which hold the place that the reader named.
            // The reading depends on the city list: a region that becomes
            // public adds the region rule to the prompt. So the tags of the
            // list clear the readings from before the change.
            {
                revalidate: EXTRACTION_CACHE_SECONDS,
                tags: cityListTags(realm),
                expected: (error) => isBudgetRefusal(error) || error instanceof UnstoredReading,
                logKey: `search:extractedFilters:${realm}`,
            },
        )();
    } catch (error) {
        if (error instanceof UnstoredReading) {
            console.warn('[Search] The model answered the filter extraction with a wrong shape; the usable part is used and not cached');
            return error.filters;
        }
        throw error;
    }
}

async function readFiltersFromQuery(
    query: string,
    realm: Realm,
    today: string,
    claimReading?: () => Promise<boolean>,
): Promise<ExtractedFilters> {
    if (claimReading && !(await claimReading())) throw new SearchBudgetSpentError('search-extraction', 'client cap');
    await spend('search-extraction');

    const prompt = filterExtractionPrompt(await getCitiesForPrompt(realm), today);

    const { result } = await aiChat<unknown>(
        prompt,
        query,
        { maxTokens: EXTRACTION_MAX_TOKENS, model: EXTRACTION_MODEL },
    );
    const wellFormed = wellFormedFiltersSchema.safeParse(result);
    if (wellFormed.success) return wellFormed.data;
    throw new UnstoredReading(extractedFiltersSchema.parse(result));
}

/**
 * The point of a place name near one municipality, as a proximity boost.
 * Cached per municipality and name; see PLACE_CACHE_SECONDS. A lookup that
 * fails, or that the budget refuses, gives no boost and is not cached.
 */
export async function resolveLocationCoordinates(
    locationName: string,
    cityId: string,
    geocoding: { country: string; language: string },
): Promise<Location | undefined> {
    const input = locationName.trim();
    if (input.length < 2) return undefined;
    try {
        const point = await createCache(
            () => lookUpPlaceNearCity(input, cityId, geocoding),
            ['search', 'placeNearCity', cityId, geocoding.country, geocoding.language, cacheText(input)],
            // The key holds a place that the reader named, so the log names the cache without it.
            { tags: [`city:${cityId}:geometry`], revalidate: PLACE_CACHE_SECONDS, expected: isBudgetRefusal, logKey: `search:placeNearCity:${cityId}` },
        )();
        return point ? { point, radiusMeters: LOCATION_BOOST_RADIUS_METERS } : undefined;
    } catch (error) {
        // A spent budget is expected under load, and the limiter has told the team.
        if (!isBudgetRefusal(error)) {
            console.error('[Location] Error resolving location coordinates:', error);
        }
        return undefined;
    }
}

/**
 * Null when Google knows no such place near the municipality: a real answer,
 * so it is cached. A failed request throws, which keeps it out of the cache.
 */
async function lookUpPlaceNearCity(
    input: string,
    cityId: string,
    { country, language }: { country: string; language: string },
): Promise<Location['point'] | null> {
    const cityWithGeometry = await getCity(cityId, { includeGeometry: true });
    if (!cityWithGeometry || !cityWithGeometry.geometry) return null;

    await spend('search-geocode');

    // Suggestions biased to the city centre, in the realm's country and language.
    const { center } = calculateGeometryBounds(cityWithGeometry.geometry);
    const found = await placeAutocomplete({
        input,
        near: `${center[1]},${center[0]}`,
        country,
        language,
    });
    // The lookup did not leave, or Google has no quota left: a spent budget
    // like the ones of this module, not a failure to report for each city.
    if (isRefusedLookup(found)) throw new SearchBudgetSpentError('google-places-autocomplete');
    const suggestions = suggestionsFrom(found);
    if (suggestions.error) throw new Error(suggestions.error.message);
    if (suggestions.data.length === 0) return null;

    // The point of the first suggestion
    const details = await placeDetails({ placeId: suggestions.data[0].placeId, language });
    if (isRefusedLookup(details)) throw new SearchBudgetSpentError('google-places-details');
    if (details.status !== 'OK') throw new Error(`Google API error: ${details.status}`);
    const place = placeFrom(details);
    return place ? { lat: place.coordinates[1], lng: place.coordinates[0] } : null;
}

/**
 * Resolve an extraction into filters the search can use, geocoding a place name
 * against `candidates` — the cities the search itself will cover.
 *
 * Scoping the geocode to those cities rather than to the whole realm matters:
 * each candidate costs a geometry read and two Google Places requests, so a
 * search the caller already pinned to one municipality should pay for one
 * lookup, not for every municipality on the platform.
 *
 * A region never costs a lookup. A lookup is biased to the centre of the
 * authority, and the centre of a region says nothing about where a square or
 * a street is: the municipalities already cover the same ground. So a region
 * is no candidate, and a query that names only a region gets no proximity
 * boost, from the region or from the municipalities.
 */
export async function processFilters(
    extractedFilters: ExtractedFilters,
    realm: Realm,
    candidates: CityAuthority[],
): Promise<{
    cityIds: string[] | undefined;
    dateRange: { start: string; end: string; } | undefined;
    locations: Location[] | undefined;
}> {
    let locations: Location[] = [];

    // Resolve location coordinates if a location name was extracted
    if (extractedFilters.locationName) {
        const locationName = extractedFilters.locationName;
        const geocoding = getRealmGeocoding(realm);
        // The model reads a realm-scoped city list but can still name anything,
        // and getCity() applies no realm filter of its own. Cap the id here too,
        // so the one caller-influenced id that reaches the database on this path
        // cannot bias the geocode with a municipality of another realm.
        const extractedCities = extractedFilters.cityIds?.length
            ? await getCityAuthoritiesInRealm(extractedFilters.cityIds, realm)
            : [];
        const extractedMunicipality = extractedCities.find(city => !isRegion(city));
        if (extractedMunicipality) {
            // If we have a specific city, try that first
            const location = await resolveLocationCoordinates(
                locationName,
                extractedMunicipality.id,
                geocoding
            );
            if (location) {
                locations.push(location);
            }
        } else if (extractedCities.length === 0) {
            // No city named in the query, so try the municipalities the search covers
            const municipalityIds = candidates.filter(city => !isRegion(city)).map(city => city.id);
            const locationPromises = municipalityIds.map(async (cityId) => {
                const location = await resolveLocationCoordinates(
                    locationName,
                    cityId,
                    geocoding
                );
                return location;
            });

            const results = await Promise.all(locationPromises);
            locations = results.filter((loc): loc is Location => loc !== undefined);
        }
    }

    return {
        cityIds: extractedFilters.cityIds || undefined,
        dateRange: extractedFilters.dateRange || undefined,
        locations: locations.length > 0 ? locations : undefined
    };
}
