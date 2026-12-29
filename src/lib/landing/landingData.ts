/**
 * Data types and view-model helpers for the landing redesign. Wire shapes are the
 * Prisma-derived db-layer types, imported (not re-declared) so server/routes/client can't drift.
 */

import type { AdministrativeBodyType, AuthorityType } from '@prisma/client';
import { normalizeText } from '@/lib/utils';
import { haversineDistance } from '@/lib/geo';
import type { RankingComponent } from '@/lib/ranking/subjects';
import type { MapSubjectRow, GeneralSubjectRow as DbGeneralSubjectRow, GeneralCityRow as DbGeneralCityRow } from '@/lib/db/subject';
import type { MapCityRow, CityMinimalWithCounts, PetitionedMapCityRow } from '@/lib/db/cities';
import type { PetitionBucket } from './petitions';
import type { UpcomingMeetingWithCity } from '@/lib/db/meetings';
import type { LatLng } from '@/lib/google-maps';

export type MapSubject = MapSubjectRow;
export type GeneralSubjectRow = DbGeneralSubjectRow;
export type GeneralCityRow = DbGeneralCityRow;

/** A cooperating municipality with its centroid + logo, for the "Municipalities map" mode. */
export type LandingMapCity = MapCityRow;

/** An out-of-network municipality with enough petitions to show on the Δήμοι map. */
export type LandingPetitionedCity = PetitionedMapCityRow;

/** Cities the landing lists — a subset of CityMinimalWithCounts. */
export type LandingListCity = Pick<
    CityMinimalWithCounts,
    'id' | 'name' | 'name_en' | 'name_municipality' | 'logoImage' | 'status' | 'authorityType' | '_count'
>;

/** A serialized (Date → string) view of UpcomingMeetingWithCity, derived so it tracks the schema. */
export type UpcomingMeeting = Pick<UpcomingMeetingWithCity, 'id' | 'cityId' | 'name'> & {
    dateTime: string;
    city: Pick<UpcomingMeetingWithCity['city'], 'id' | 'name' | 'name_municipality' | 'logoImage' | 'timezone'>;
    administrativeBody: { name: string } | null;
};

/** A much-discussed subject as the "?" drawer's subject door shows one: only what it links and labels. */
export type LandingHotSubject = Pick<GeneralSubjectRow, 'id' | 'name' | 'cityId' | 'cityName' | 'councilMeetingId' | 'logoImage'>;

/** A subject page's path — the one place the landing spells it. */
export function subjectPath(cityId: string, meetingId: string, subjectId: string): string {
    return `/${cityId}/${meetingId}/subjects/${subjectId}`;
}

/** The topic accent shown on chips, pins and cards. */
export type SubjectTopic = { name: string; color: string; icon: string | null };

/** Display model for one geo-located subject on the landing map/lists. */
export type LandingSubject = {
    id: string;
    title: string;
    /** the description as plain text, cut to a preview (see previewDescription) */
    descriptionPreview: string;
    /** the description runs past the preview — the selected card fetches the rest (see useFullDescription) */
    descriptionTruncated: boolean;
    cityId: string;
    cityName: string;
    /** the kind of authority that discussed the subject — a region subject has a pin of its own shape */
    authorityType: AuthorityType;
    /** the municipality in "Δήμος X" form, shown on cards when the subject has no address */
    nameMunicipality: string;
    /** the municipality's logo URL (shown on the subject card), or null */
    cityLogo: string | null;
    meetingId: string;
    lat: number;
    lng: number;
    /** meeting date as ISO string (missing for unscheduled data) */
    date: string | null;
    /** IANA timezone of the city, so `date` renders as the city's local day */
    cityTimezone: string;
    /** the street/area the subject refers to (Location.text) */
    where: string;
    /** the administrative body (όργανο) name, e.g. "Δημοτικό Συμβούλιο"; null when unknown */
    bodyName: string | null;
    /** the όργανο type (council/committee/community) — drives list ranking; null when unknown */
    adminBodyType: AdministrativeBodyType | null;
    topicId: string | null;
    topic: SubjectTopic;
    durationMin: number;
    speakers: number;
    /** among the most-discussed subjects → bigger pin, flame tag */
    hot: boolean;
    href: string;
    /** dev-only: ranking score + breakdown for the on-card debug overlay. Unset in production. */
    _debugRanking?: { score: number; components: RankingComponent[] };
};

/** A municipality's non-located subjects (LandingSubjects anchored at the city centroid, empty
 *  `where`). `nameMunicipality` is the genitive form (e.g. "Δήμος Χαλανδρίου"). */
export type LandingGeneralCity = {
    cityId: string;
    cityName: string;
    authorityType: AuthorityType;
    nameMunicipality: string;
    lng: number;
    lat: number;
    subjects: LandingSubject[];
};

/** One δήμος's total subjects, for the zoomed-out per-municipality markers: a donut of its topic mix
 *  with the total in the ring's bottom gap and the municipality logo in the middle. `geometry` (from
 *  mapCities) frames the zoom-in on click; null when the δήμος has no boundary in the payload.
 *  `logoImage` null → the marker falls back to the city's initial. */
export type MunicipalitySubjectCount = {
    cityId: string;
    authorityType: AuthorityType;
    /** plain name — the initial-letter fallback when there's no logo */
    cityName: string;
    /** genitive form (e.g. "Δήμος Χανίων") — used for the marker's accessible label */
    nameMunicipality: string;
    logoImage: string | null;
    count: number;
    /** the counted subjects themselves — the marker's donut derives its topic arcs from these */
    members: LandingSubject[];
    /** where the donut sits — the δήμος centroid, or the mean of its subjects as a fallback */
    lng: number;
    lat: number;
    geometry: GeoJSON.Geometry | null;
};

/**
 * Totals per δήμος for the zoomed-out view: located + non-located subjects summed by city, placed at
 * the δήμος centroid (from mapCities) so every number sits on its municipality rather than drifting
 * with the subjects. Name/logo/geometry come from mapCities (authoritative); a δήμος not in mapCities
 * falls back to the mean of its own points and the first logo/name seen on its subjects. Pure.
 */
export function aggregateMunicipalityCounts(
    located: LandingSubject[],
    general: LandingGeneralCity[],
    mapCities: MapCityRow[],
): MunicipalitySubjectCount[] {
    const known = new Map(mapCities.map((c) => [c.id, c]));
    const acc = new Map<
        string,
        {
            cityId: string;
            cityName: string;
            authorityType: AuthorityType;
            nameMunicipality: string;
            logoImage: string | null;
            count: number;
            members: LandingSubject[];
            lngSum: number;
            latSum: number;
            n: number;
        }
    >();
    const bump = (s: {
        cityId: string;
        cityName: string;
        authorityType: AuthorityType;
        nameMunicipality: string;
        cityLogo: string | null;
        members: LandingSubject[];
        lng: number;
        lat: number;
    }) => {
        const e = acc.get(s.cityId);
        if (e) {
            e.count += s.members.length;
            e.members.push(...s.members);
            e.lngSum += s.lng;
            e.latSum += s.lat;
            e.n += 1;
            e.logoImage ??= s.cityLogo;
        } else {
            acc.set(s.cityId, {
                cityId: s.cityId,
                cityName: s.cityName,
                authorityType: s.authorityType,
                nameMunicipality: s.nameMunicipality,
                logoImage: s.cityLogo,
                count: s.members.length,
                members: [...s.members],
                lngSum: s.lng,
                latSum: s.lat,
                n: 1,
            });
        }
    };
    for (const s of located)
        bump({ cityId: s.cityId, cityName: s.cityName, authorityType: s.authorityType, nameMunicipality: s.nameMunicipality, cityLogo: s.cityLogo, members: [s], lng: s.lng, lat: s.lat });
    for (const c of general)
        bump({ cityId: c.cityId, cityName: c.cityName, authorityType: c.authorityType, nameMunicipality: c.nameMunicipality, cityLogo: c.subjects[0]?.cityLogo ?? null, members: c.subjects, lng: c.lng, lat: c.lat });

    return Array.from(acc.values()).map((e) => {
        const city = known.get(e.cityId);
        return {
            cityId: e.cityId,
            cityName: e.cityName,
            authorityType: e.authorityType,
            nameMunicipality: e.nameMunicipality,
            logoImage: city?.logoImage ?? e.logoImage,
            count: e.count,
            members: e.members,
            lng: city?.lng ?? e.lngSum / e.n,
            lat: city?.lat ?? e.latSum / e.n,
            geometry: city?.geometry ?? null,
        };
    });
}

/** An out-of-network δήμος the visitor clicked on the map (shaded orange, "request it").
 *  `petitionBucket` rides along when the δήμος is on the petition layer, so the preview can say
 *  how many petitions it already has. */
export type ClickedMunicipality = {
    id: string;
    name: string;
    geometry: GeoJSON.Geometry;
    petitionBucket?: PetitionBucket | null;
} & LatLng;
/** Open "co-located subjects" box — the subjects at one map point + its screen position. */
export type CoLocatedBox = { subjects: LandingSubject[]; x: number; y: number };
/** Open "general subjects" box — a municipality's non-located subjects + screen position. */
export type GeneralBox = { city: LandingGeneralCity; x: number; y: number };

export function toGeneralCities(
    rows: GeneralCityRow[],
    /** localized fallback topic name for subjects with no topic */
    generalLabel = 'Γενικά',
): LandingGeneralCity[] {
    // The row carries the city's name/genitive/logo (see getGeneralSubjectsCached), so there's no
    // per-city reconciliation against the loaded city list — the marker + cards render from it.
    return rows
        .filter((row) => isValidLngLat(row.lng, row.lat))
        .map((row) => ({
        cityId: row.cityId,
        cityName: row.cityName,
        authorityType: row.authorityType,
        nameMunicipality: row.nameMunicipality,
        lng: row.lng,
        lat: row.lat,
        subjects: row.subjects.map((s) => ({
            id: s.id,
            title: s.name,
            descriptionPreview: s.descriptionPreview,
            descriptionTruncated: s.descriptionTruncated,
            cityId: s.cityId,
            cityName: row.cityName,
            authorityType: row.authorityType,
            nameMunicipality: row.nameMunicipality,
            cityLogo: row.logoImage,
            meetingId: s.councilMeetingId,
            // no point of its own — anchored at the city centroid for the shared marker
            lat: row.lat,
            lng: row.lng,
            date: s.meetingDate ?? null,
            cityTimezone: s.cityTimezone,
            where: '',
            bodyName: s.bodyName ?? null,
            adminBodyType: s.adminBodyType ?? null,
            topicId: s.topicId ?? null,
            topic: { name: s.topicName ?? generalLabel, color: s.topicColor, icon: s.topicIcon ?? null },
            durationMin: Math.round((s.discussionTimeSeconds ?? 0) / 60),
            speakers: s.speakerCount ?? 0,
            hot: false,
            href: subjectPath(s.cityId, s.councilMeetingId, s.id),
        })),
    }));
}

/** How many of the most-discussed subjects get the "πολυσυζητημένο" treatment. */
const HOT_COUNT = 3;

/** Guards against corrupt/out-of-range coordinates (e.g. an unswapped or projected point)
 *  that would otherwise crash Mapbox's setLngLat with "latitude must be between -90 and 90". */
export function isValidLngLat(lng: number, lat: number): boolean {
    return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90;
}

export function toLandingSubjects(
    rows: MapSubject[],
    /** localized fallback topic name for subjects with no topic */
    generalLabel = 'Γενικά',
): LandingSubject[] {
    const subjects = rows
        .filter((s): s is MapSubject & { geometry: GeoJSON.Point } => {
            if (s.geometry?.type !== 'Point') return false;
            const [lng, lat] = s.geometry.coordinates;
            return isValidLngLat(lng, lat);
        })
        .map((s) => {
            const [lng, lat] = s.geometry.coordinates;
            return {
                id: s.id,
                title: s.name,
                descriptionPreview: s.descriptionPreview,
                descriptionTruncated: s.descriptionTruncated,
                cityId: s.cityId,
                cityName: s.cityName,
                authorityType: s.authorityType,
                nameMunicipality: s.nameMunicipality,
                cityLogo: s.logoImage,
                meetingId: s.councilMeetingId,
                lat,
                lng,
                date: s.meetingDate ?? null,
                cityTimezone: s.cityTimezone,
                where: s.locationText ?? '',
                bodyName: s.bodyName ?? null,
                adminBodyType: s.adminBodyType ?? null,
                topicId: s.topicId ?? null,
                topic: { name: s.topicName ?? generalLabel, color: s.topicColor, icon: s.topicIcon ?? null },
                durationMin: Math.round((s.discussionTimeSeconds ?? 0) / 60),
                speakers: s.speakerCount ?? 0,
                hot: false,
                href: subjectPath(s.cityId, s.councilMeetingId, s.id),
            };
        });

    [...subjects]
        .sort((a, b) => b.durationMin - a.durationMin)
        .slice(0, HOT_COUNT)
        .forEach((s) => {
            if (s.durationMin > 0) s.hot = true;
        });

    return subjects;
}

/* ============================ SEARCH ============================ */

/**
 * The words a Greek address opens with, unaccented (normalizeText strips the
 * accents before this is consulted), with any trailing full stop removed.
 */
const ADDRESS_PREFIXES = new Set([
    'οδος', 'οδου', 'οδο', 'λεωφορος', 'λεωφορου', 'λεωφ', 'πλατεια', 'πλατειας', 'πλ', 'αγ',
]);

/**
 * A house number: a whole number of at most three digits.
 *
 * The length is what separates it from the number a question about the councils
 * actually carries, which is a year — "προϋπολογισμός 2026" must reach the
 * index, not the geocoder. Three digits covers nearly every street number, and
 * what it misses still has the address row one key away.
 */
const HOUSE_NUMBER = /(?:^|\s)\d{1,3}\b/;

/**
 * Whether the text reads as a street address rather than as a question.
 *
 * Enter has to choose between moving the map and searching the discussions, and
 * the subject index cannot make that call: "Πατησίων 76" matches no subject
 * title, which is exactly what an unanswerable question looks like too. So the
 * choice rests on the shape of the text — a house number above all, then the
 * words an address actually starts with.
 *
 * Deliberately narrow. Everything it does not recognise becomes a search, and
 * the address row stays in the dropdown one click away for what it misses.
 */
export function looksLikeAddress(query: string): boolean {
    const text = normalizeText(query).trim();
    if (!text) return false;
    if (HOUSE_NUMBER.test(text)) return true;
    const [first] = text.split(/\s+/);
    return ADDRESS_PREFIXES.has(first.replace(/\.+$/, ''));
}

/** True when the address text already names its municipality, so a card can drop the extra label. */
export function addressNamesCity(where: string, cityName: string): boolean {
    if (!where || !cityName) return false;
    return normalizeText(where).trim().includes(normalizeText(cityName).trim());
}

/**
 * The location line on a card/tooltip: address + municipality ("…, Δήμος Ζωγράφου"), or just the
 * municipality when there's no address (and no municipality when the address already names it).
 */
export function subjectLocationLine(subject: LandingSubject): string {
    if (!subject.where) return subject.nameMunicipality;
    const hideCity = addressNamesCity(subject.where, subject.cityName);
    return [subject.where, hideCity ? null : subject.nameMunicipality].filter(Boolean).join(', ');
}

/* ============================ VIEWPORT ============================ */

/** Current map view: bounds (west/south/east/north) + centre, in lng/lat degrees. */
export type MapViewport = { w: number; s: number; e: number; n: number; clng: number; clat: number };

/** Whether the subject's point falls inside the viewport bounds. Takes only the bounds so callers
 *  that have no meaningful centre (e.g. counting against live map bounds) don't fabricate one. */
export function subjectInViewport(s: LandingSubject, v: Pick<MapViewport, 'w' | 's' | 'e' | 'n'>): boolean {
    return s.lng >= v.w && s.lng <= v.e && s.lat >= v.s && s.lat <= v.n;
}

/** The `n` subjects closest to a point (squared-degree distance — fine at city scale). */
export function nearestSubjects(subjects: LandingSubject[], clat: number, clng: number, n: number): LandingSubject[] {
    const d2 = (s: LandingSubject) => (s.lat - clat) ** 2 + (s.lng - clng) ** 2;
    return [...subjects].sort((a, b) => d2(a) - d2(b)).slice(0, n);
}

/** Subjects within `km` of a point (haversine), nearest first — for the address search. */
export function subjectsWithinKm(subjects: LandingSubject[], lat: number, lng: number, km: number): LandingSubject[] {
    // haversineDistance takes [lng, lat] points and returns metres → convert the radius to metres.
    const maxMeters = km * 1000;
    return subjects
        .map((s) => ({ s, d: haversineDistance([lng, lat], [s.lng, s.lat]) }))
        .filter(({ d }) => d <= maxMeters)
        .sort((a, b) => a.d - b.d)
        .map(({ s }) => s);
}

/** Key identifying an exact location, so subjects at the same spot group together. */
export function locationKey(s: LandingSubject): string {
    return `${s.lng.toFixed(5)},${s.lat.toFixed(5)}`;
}

/* ============================ INTEREST ============================ */

/** The municipality a visitor seems interested in — a known city or an out-of-network name. */
export type MunicipalityInterest =
    | { kind: 'known'; cityId: string; name: string; nameMunicipality: string }
    | { kind: 'unknown'; name: string };

/** Drops a leading "δήμος/δήμου/δήμο" word from a normalized string ("δημος χανιων" → "χανιων"). */
function stripDimosPrefix(normalized: string): string {
    const parts = normalized.split(/\s+/);
    return parts.length > 1 && parts[0].startsWith('δημ') ? parts.slice(1).join(' ') : normalized;
}

/** Fuzzy name match: exact, or one contains the other (guarded by length to avoid noise). */
function nameMatches(q: string, target: string): boolean {
    if (!target) return false;
    if (q === target) return true;
    return q.length >= 4 && (target.includes(q) || q.includes(target));
}

/**
 * Whether a δήμος matches a name search (the Δήμοι tab's search box). A substring match on any of
 * its names (the short name, the "Δήμος X" form, a Latin name), accent- and case-insensitive. An
 * empty query matches everything.
 */
export function matchesMunicipalityName(query: string, ...names: (string | null | undefined)[]): boolean {
    const q = normalizeText(query).trim();
    if (!q) return true;
    return names.some((name) => !!name && normalizeText(name).includes(q));
}

export function detectMunicipalityQuery(
    query: string,
    cities: { id: string; name: string; name_municipality: string }[],
): MunicipalityInterest | null {
    const raw = query.trim();
    if (!raw) return null;
    const tokens = raw.split(/\s+/);
    const hasDimos = tokens.length > 1 && normalizeText(tokens[0]).trim().startsWith('δημ');
    const displayName = hasDimos ? tokens.slice(1).join(' ') : raw;
    const namePart = normalizeText(displayName).trim();
    const fullQuery = normalizeText(raw).trim();
    const known = cities.find((c) => {
        const cn = normalizeText(c.name).trim();
        const cmFull = normalizeText(c.name_municipality).trim();
        const cmName = stripDimosPrefix(cmFull);
        return nameMatches(namePart, cn) || nameMatches(namePart, cmName) || fullQuery === cmFull;
    });
    if (known) return { kind: 'known', cityId: known.id, name: known.name, nameMunicipality: known.name_municipality };
    if (hasDimos && namePart.length >= 3) return { kind: 'unknown', name: displayName };
    return null;
}

/**
 * Resolves a query to a matching topic id (so it applies that filter like clicking the badge).
 * Conservative: needs ≥4 chars and an exact/prefix match against a topic name. Null otherwise.
 */
export function detectCategoryQuery(query: string, topics: { id: string; name: string }[]): string | null {
    const q = normalizeText(query).trim();
    if (q.length < 4) return null;
    for (const t of topics) {
        const tn = normalizeText(t.name).trim();
        if (tn === q || tn.startsWith(q) || q.startsWith(tn)) return t.id;
        // word-level match, ignoring punctuation like "&" — so "αδεσποτα" hits "Ζώα & Αδέσποτα".
        const words = tn.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        if (words.some((w) => w === q || w.startsWith(q) || q.startsWith(w))) return t.id;
    }
    return null;
}

/** Groups subjects sharing an exact location into one entry (order preserved). */
export function groupByLocation(subjects: LandingSubject[]): LandingSubject[][] {
    const groups = new Map<string, LandingSubject[]>();
    for (const s of subjects) {
        const key = locationKey(s);
        const g = groups.get(key);
        if (g) g.push(s);
        else groups.set(key, [s]);
    }
    return Array.from(groups.values());
}
