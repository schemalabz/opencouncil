import prisma from './prisma';
import { TOPICLESS_COLOR } from '@/lib/topicStyle';
import {
    Subject,
    SpeakerContribution,
    Location,
    Topic,
    VoteType,
    Prisma,
    Realm,
    AdministrativeBodyType,
} from '@prisma/client';
import { PersonWithRelations } from '@/lib/db/people';
import { extractUtteranceIds } from '@/lib/utils/references';
import { isAdministrativeBodyType } from '@/lib/utils/administrativeBodies';
import { isCalendarDay } from '@/lib/zod-schemas/dates';
import { queryFlag } from '@/lib/zod-schemas/primitives';
import { dayBounds } from '@/lib/dates/dayBounds';
import { DEFAULT_TIMEZONE } from '@/lib/formatters/time';
import { previewDescription } from '@/lib/formatters/markdown';
import { getContributionCount } from '@/lib/utils';
import { SUBJECT_ADDED_ORDER } from './subjectOrder';
import { roleWithRelationsInclude } from './types/roles';
import { subjectDecisionSelect, type SubjectDecision } from './types/decision';
import { withoutEditorIds, type SubjectColumns } from './types/subjectEditors';
import type { SubjectRecord } from '@/lib/votesForViewer';
import { subjectHighlightsInclude, type SubjectHighlight } from './types/highlight';
// Import from the leaf (not the `../cache` barrel, which re-exports cache/queries → auth → env
// and would drag that heavy server-only chain into this widely-imported module).
import { createCache } from '../cache/index';
import { publicMeetingWhere } from '../cityStatus';
import { ALL_SCOPE, primaryMeetingWhere, readTier, type TierScope } from '@/lib/utils/bodyTier';
import { meetingLabelInCity } from '@/lib/meetingName';

// The landing subject finders are realm + filter keyed in the data cache. Releasing/unreleasing
// a meeting busts the tag (see toggleMeetingRelease); the TTL is a safety net for other changes
// (e.g. a re-processed transcript) that don't toggle release.
const LANDING_SUBJECTS_TTL = 900; // 15 min
/** Cache tag for the landing subject lists/counts of a realm — revalidate it on meeting release. */
export const landingSubjectsTag = (realm: Realm) => `realm:${realm}:landing-subjects`;
/** The shape of a cached subject row. Bump it when the row's fields change, so a deployment whose
 *  cache namespace is not build-keyed never serves rows of the previous shape for a TTL. */
const LANDING_ROW_VERSION = 'v3';

/** Deterministic cache-key fragment for a filter set (arrays sorted so order can't split keys). */
function subjectFilterKey(f: MapSubjectFilters): string {
    return [
        f.monthsBack ?? '',
        f.daysBack ?? '',
        f.allTime ? '1' : '',
        (f.topicIds ?? []).slice().sort().join('.'),
        (f.cityIds ?? []).slice().sort().join('.'),
        // No tier means the primary tier, not every body (see BodyScope).
        f.tier ?? 'primary',
        (f.bodyTypes ?? []).slice().sort().join('.'),
        f.dateFrom ?? '',
        f.dateTo ?? '',
        // Prefixed so that "no id restriction" and "restrict to no ids" — which
        // now mean opposite things in buildMapSubjectWhere — cannot share a key.
        f.subjectIds ? `ids:${f.subjectIds.slice().sort().join('.')}` : '',
    ].join('|');
}

// Shared include blocks for Subject queries
const contributionsInclude = {
    include: {
        speaker: {
            include: {
                roles: roleWithRelationsInclude
            },
        },
    },
    orderBy: [{ order: 'asc' as const }, { createdAt: 'asc' as const }],
} satisfies Prisma.SpeakerContributionFindManyArgs;

const introducedByInclude = {
    include: {
        roles: roleWithRelationsInclude
    },
} satisfies Prisma.PersonDefaultArgs;

/** Person select with elected order — shared by votes and attendance queries */
const personWithElectedOrderSelect = {
    select: {
        id: true,
        name: true,
        roles: {
            select: { electedOrder: true, administrativeBodyId: true },
            where: { electedOrder: { not: null } },
        },
    },
} satisfies Prisma.PersonDefaultArgs;

const votesInclude = {
    select: {
        voteType: true,
        person: personWithElectedOrderSelect,
    },
    orderBy: { person: { name: 'asc' as const } },
} satisfies Prisma.SubjectVoteFindManyArgs;

const attendanceInclude = {
    select: {
        status: true,
        person: personWithElectedOrderSelect,
    },
} satisfies Prisma.SubjectAttendanceFindManyArgs;

// Type for location with coordinates
export type LocationWithCoordinates = Location & {
    coordinates?: {
        x: number;
        y: number;
    };
};

type VotePerson = { id: string; name: string; roles: { electedOrder: number | null; administrativeBodyId: string | null }[] };

/** A subject as a page gets it: a vote names its person only for a viewer who may see it (`recordForViewer`). */
export type SubjectWithRelations = SubjectColumns & SubjectRecord<VotePerson> & {
    contributions: (SpeakerContribution & {
        speaker: PersonWithRelations | null;
    })[];
    highlights: SubjectHighlight[];
    location: LocationWithCoordinates | null;
    topic: Topic | null;
    introducedBy: PersonWithRelations | null;
    discussedIn: (SubjectColumns & { topic: Topic | null }) | null;
    decision: SubjectDecision | null;
};

/** A subject with the person of each vote and each attendance row: for the server, and for a viewer who may see the names. */
export type SubjectWithVoters = Omit<SubjectWithRelations, 'votes' | 'attendance'> & {
    votes: { voteType: VoteType; person: VotePerson }[];
    attendance: { status: 'PRESENT' | 'ABSENT'; person: VotePerson }[];
};

/** What a subject card needs beyond the ranked subject itself. */
export interface SubjectCardExtras {
    locationText: string | null;
    introducedBy: PersonWithRelations | null;
}

/**
 * Location text and introducer for a named set of subjects, keyed by id.
 *
 * The cards used to reach these off {@link getSubjectsForMeeting}, which loads
 * every subject of every meeting a ranked subject came from — a full agenda's
 * prose to read two fields off seven rows. One query, only the rows displayed,
 * only the columns read.
 */
export async function getSubjectCardExtras(subjectIds: string[]): Promise<Map<string, SubjectCardExtras>> {
    if (subjectIds.length === 0) return new Map();

    const rows = await prisma.subject.findMany({
        where: { id: { in: subjectIds } },
        select: {
            id: true,
            location: { select: { text: true } },
            introducedBy: introducedByInclude,
        },
    });

    return new Map(rows.map(row => [row.id, {
        locationText: row.location?.text ?? null,
        introducedBy: row.introducedBy,
    }]));
}

/**
 * All-time total subjects for one city — the figure the city page quotes when it
 * says how much there is to search.
 *
 * Deliberately the same visibility rule as {@link getSubjectCountsByCityCached}
 * (released, past-dated, actually discussed), so the number a δήμος shows on its
 * own page matches the one it shows in the landing directory. It differs only in
 * scope: the city is already known here, so there is no realm to resolve and no
 * whole-realm groupBy to compute.
 */
export async function getSubjectCountForCity(cityId: string): Promise<number> {
    return prisma.subject.count({
        where: {
            cityId,
            contributions: { some: {} },
            councilMeeting: {
                released: true,
                dateTime: { lte: new Date() },
                ...primaryMeetingWhere,
            },
        },
    });
}

/**
 * All-time total subjects per city ({ cityId: count }) for the Δήμοι *directory* tab, shown
 * next to each city's all-time meetings/persons totals (MunicipalitiesList). It is deliberately
 * independent of the map's date range/filters — it is NOT the count of pins currently on the
 * map, so it is expected to exceed the default-range map results. Same base visibility as the
 * map endpoints (realm, public status, released, past-dated, discussed).
 */
export async function getSubjectCountsByCityCached(realm: Realm): Promise<Record<string, number>> {
    return createCache(
        async () => {
            const grouped = await prisma.subject.groupBy({
                by: ['cityId'],
                where: {
                    contributions: { some: {} },
                    councilMeeting: {
                        ...publicMeetingWhere(realm),
                        dateTime: { lte: new Date() },
                    },
                },
                _count: { _all: true },
            });
            return Object.fromEntries(grouped.map((g) => [g.cityId, g._count._all]));
        },
        ['subject-counts', realm],
        { revalidate: LANDING_SUBJECTS_TTL, tags: [landingSubjectsTag(realm)] },
    )();
}

/**
 * Discussion seconds per subject, matching the subject page exactly (getStatisticsForTranscript
 * in statistics.ts): tagged SUBJECT_DISCUSSION utterance durations over non-procedural segments.
 * A single GROUP BY aggregate, so it scales to the landing's large subject sets.
 */
export async function getDiscussionSecondsForSubjects(subjectIds: string[]): Promise<Map<string, number>> {
    const seconds = new Map<string, number>();
    if (subjectIds.length === 0) return seconds;

    // A subject with a tagged utterance gets a row; the sum excludes procedural segments,
    // so it can legitimately be 0.
    const rows = await prisma.$queryRaw<{ subjectId: string; seconds: number }[]>`
        SELECT u."discussionSubjectId" AS "subjectId",
               COALESCE(SUM(u."endTimestamp" - u."startTimestamp")
                        FILTER (WHERE sm.type IS NULL OR sm.type::text <> 'procedural'), 0)::float8 AS seconds
        FROM "Utterance" u
        JOIN "SpeakerSegment" ss ON ss.id = u."speakerSegmentId"
        LEFT JOIN "Summary" sm ON sm."speakerSegmentId" = ss.id
        WHERE u."discussionSubjectId" IN (${Prisma.join(subjectIds)})
          AND u."discussionStatus"::text = 'SUBJECT_DISCUSSION'
        GROUP BY u."discussionSubjectId"
    `;
    for (const r of rows) seconds.set(r.subjectId, Math.max(0, Number(r.seconds)));
    return seconds;
}

// ── Landing map subjects ──────────────────────────────────────────────────────
// Single source for the landing map's subject queries + wire types, imported by both the
// interactive routes and the server-side initial load (page.tsx) so nothing is re-declared.

export type MapSubjectFilters = {
    monthsBack?: number;
    daysBack?: number | null;
    allTime?: boolean;
    topicIds?: string[];
    cityIds?: string[];
    /** Which tiers (see BodyScope). Absent, the primary tier. */
    tier?: TierScope;
    /** Narrows inside the tier. */
    bodyTypes?: AdministrativeBodyType[];
    dateFrom?: string | null;
    dateTo?: string | null;
    /** true → located subjects (map pins); false → non-located (general/city list);
     *  omitted → both (the "hot subjects" ranking doesn't care where a subject is). */
    located?: boolean;
    /** Restrict to these subjects, for a caller that already chose them — the
     *  landing's search hydrates the ids Elasticsearch ranked. Never parsed from
     *  the query string: the other filters describe a window, this one names rows. */
    subjectIds?: string[];
};

/** A date bound of the map's URL: a calendar day, as the map writes it, or nothing. */
function calendarDayParam(value: string | null): string | null {
    return isCalendarDay(value) ? value : null;
}

/**
 * Parse the landing map's query params into MapSubjectFilters. Validates the enum/numbers/dates so
 * junk (`?bodyType=foo`, `?daysBack=abc`, `?dateFrom=abc`) is dropped rather than reaching Prisma
 * and 500-ing.
 */
export function parseMapSubjectFilters(searchParams: URLSearchParams): MapSubjectFilters {
    const num = (v: string | null) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
    return {
        monthsBack: num(searchParams.get('monthsBack')),
        daysBack: num(searchParams.get('daysBack')) ?? null,
        allTime: queryFlag.catch(false).parse(searchParams.get('allTime') ?? ''),
        topicIds: (searchParams.get('topicIds') || '').split(',').filter(Boolean),
        cityIds: (searchParams.get('cityIds') || '').split(',').filter(Boolean),
        tier: readTier(searchParams.get('tier')) ?? undefined,
        bodyTypes: (searchParams.get('bodyType') || '').split(',').filter(isAdministrativeBodyType),
        dateFrom: calendarDayParam(searchParams.get('dateFrom')),
        dateTo: calendarDayParam(searchParams.get('dateTo')),
    };
}

/** The subject-map wire shape — imported by the routes AND the client (no re-declaration). */
export type MapSubjectRow = {
    id: string;
    name: string;
    /** the description as plain text, cut to DESCRIPTION_PREVIEW_CHARS (see previewDescription) */
    descriptionPreview: string;
    /** the description runs past the preview — GET /api/subject/{id}/description has the rest */
    descriptionTruncated: boolean;
    cityId: string;
    cityName: string;
    nameMunicipality: string;
    logoImage: string | null;
    /** IANA timezone of the city, so meeting dates render in the city's local day */
    cityTimezone: string;
    councilMeetingId: string;
    meetingDate?: string;
    meetingName?: string;
    bodyName?: string | null;
    adminBodyType?: AdministrativeBodyType | null;
    locationText?: string;
    locationType?: string;
    topicId?: string | null;
    topicName?: string;
    topicColor: string;
    topicIcon?: string | null;
    discussionTimeSeconds?: number;
    speakerCount?: number;
    geometry: GeoJSON.Geometry;
};

/** Non-located subject row — the same wire shape without the map-pin-only fields. */
export type GeneralSubjectRow = Omit<MapSubjectRow, 'geometry' | 'locationText' | 'locationType'>;

/** The fields every subject row shares; a caller adds what it shows of the description. */
type SubjectRowBase = Omit<GeneralSubjectRow, 'descriptionPreview' | 'descriptionTruncated'>;

/** A much-discussed subject for the MCP's hot-subjects tool and the directory of a body type:
 *  the shared fields plus the description in full, which the tool quotes. No preview: neither
 *  shows one. */
export type HotSubjectRow = SubjectRowBase & { description: string };

/** A municipality's non-located subjects + its centroid, for the "general subjects" marker.
 *  Carries the city's display fields (name/genitive/logo) so the client renders straight from the
 *  row instead of re-joining against the loaded city list. */
export type GeneralCityRow = {
    cityId: string;
    cityName: string;
    /** genitive municipality form, e.g. "Δήμος Χαλανδρίου" */
    nameMunicipality: string;
    logoImage: string | null;
    lng: number;
    lat: number;
    subjects: GeneralSubjectRow[];
};

const mapSubjectInclude = {
    councilMeeting: {
        select: {
            dateTime: true,
            name: true,
            name_en: true,
            kind: true,
            sessionNumber: true,
            urgent: true,
            administrativeBody: { select: { name: true, name_en: true, type: true } },
            // City display fields travel on every row so the client needn't reconcile against
            // the loaded city list (Subject reaches City only through councilMeeting).
            city: { select: { name: true, name_municipality: true, logoImage: true, timezone: true } },
        },
    },
    topic: { select: { name: true, name_en: true, colorHex: true, icon: true } },
    location: { select: { text: true, type: true } },
    // Only the count is needed. Selecting rows to call .length on transfers one row per
    // contribution per subject across an unbounded date range.
    _count: { select: { contributions: true } },
} satisfies Prisma.SubjectInclude;

type MapSubjectPayload = Prisma.SubjectGetPayload<{ include: typeof mapSubjectInclude }>;

/** The window the map lists when a caller names no positive quick range and no explicit dates. */
const DEFAULT_MONTHS_BACK = 6;

/**
 * The start of the quick-range window (daysBack / monthsBack), counted back from `now`.
 * Undefined for allTime, and when neither count is set: the caller decides what that means.
 * Shared with the map's search so a search and a listing read the pill the same way.
 */
export function quickRangeStart(f: Pick<MapSubjectFilters, 'allTime' | 'daysBack' | 'monthsBack'>, now: Date): Date | undefined {
    if (f.allTime) return undefined;
    const start = new Date(now);
    if (f.daysBack && f.daysBack > 0) start.setDate(start.getDate() - f.daysBack);
    else if (f.monthsBack && f.monthsBack > 0) start.setMonth(start.getMonth() - f.monthsBack);
    else return undefined;
    return start;
}

/**
 * Shared where-clause for the map subject queries (realm required). `located` picks map-pins
 * (locationId set) vs the general/city list (locationId null). Future-dated meetings are always
 * excluded; explicit from/to overrides the quick range; allTime drops only the lower bound.
 */
/** `realm: null` spans every realm — for a caller that ranks the whole platform, like the image backfill. */
export function buildMapSubjectWhere(realm: Realm | null, f: MapSubjectFilters): Prisma.SubjectWhereInput {
    const now = new Date();
    const dateTime: { gte?: Date; lte: Date } = { lte: now };
    if (f.dateFrom || f.dateTo) {
        // The map spans many cities, and a where clause reads a day in one
        // zone. DEFAULT_TIMEZONE is the zone of the Greek cities; for a city
        // in another zone, a meeting near midnight can fall on the next day.
        if (f.dateFrom) dateTime.gte = dayBounds(f.dateFrom, DEFAULT_TIMEZONE).start;
        if (f.dateTo) {
            const to = dayBounds(f.dateTo, DEFAULT_TIMEZONE).end;
            if (to < now) dateTime.lte = to;
        }
    } else if (!f.allTime) {
        dateTime.gte = quickRangeStart(f, now) ?? quickRangeStart({ monthsBack: DEFAULT_MONTHS_BACK }, now);
    }
    return {
        // undefined → no constraint (both located and non-located subjects)
        locationId: f.located === undefined ? undefined : f.located === false ? null : { not: null },
        // only subjects actually discussed (≥1 speaker contribution)
        contributions: { some: {} },
        // Presence, not length: this filter names rows rather than describing a
        // window, so an empty list means "none of them" and must not fall back
        // to the whole realm the way the window filters below do.
        ...(f.subjectIds ? { id: { in: f.subjectIds } } : {}),
        ...(f.topicIds?.length ? { topicId: { in: f.topicIds } } : {}),
        ...(f.cityIds?.length ? { cityId: { in: f.cityIds } } : {}),
        councilMeeting: {
            ...publicMeetingWhere(realm, { tier: f.tier, types: f.bodyTypes }),
            dateTime,
        },
    };
}

/** The wire fields shared by every row (everything except geometry/location and the description). */
function toSubjectRowBase(s: MapSubjectPayload, discussionSeconds: Map<string, number>): SubjectRowBase {
    return {
        id: s.id,
        name: s.name,
        cityId: s.cityId,
        cityName: s.councilMeeting.city.name,
        nameMunicipality: s.councilMeeting.city.name_municipality,
        logoImage: s.councilMeeting.city.logoImage,
        cityTimezone: s.councilMeeting.city.timezone,
        councilMeetingId: s.councilMeetingId,
        meetingDate: s.councilMeeting?.dateTime?.toISOString(),
        meetingName: meetingLabelInCity(s.councilMeeting, 'el'),
        bodyName: s.councilMeeting?.administrativeBody?.name ?? null,
        adminBodyType: s.councilMeeting?.administrativeBody?.type ?? null,
        topicId: s.topicId,
        topicName: s.topic?.name,
        topicColor: s.topic?.colorHex || TOPICLESS_COLOR,
        topicIcon: s.topic?.icon,
        discussionTimeSeconds: Math.round(discussionSeconds.get(s.id) ?? 0),
        speakerCount: getContributionCount(s),
    };
}

/** The query behind getMapSubjectsCached, uncached — for a caller whose filter set is
 *  unbounded (a search result set names its rows), which would otherwise fill the data
 *  cache with entries no second request ever reads. */
export async function getMapSubjects(realm: Realm, filters: MapSubjectFilters): Promise<MapSubjectRow[]> {
    const subjects = await prisma.subject.findMany({
        where: buildMapSubjectWhere(realm, { ...filters, located: true }),
        include: mapSubjectInclude,
    });

    const locationIds = subjects.map((s) => s.locationId).filter((id): id is string => Boolean(id));
    if (locationIds.length === 0) return [];

    const geometries = await prisma.$queryRaw<{ id: string; geometry: string }[]>`
        SELECT id, ST_AsGeoJSON(coordinates, 15, 0)::text AS geometry
        FROM "Location"
        WHERE id IN (${Prisma.join(locationIds)})
    `;
    const geometryMap = new Map<string, GeoJSON.Geometry>(
        geometries.map((g) => [g.id, JSON.parse(g.geometry) as GeoJSON.Geometry] as const),
    );

    const located = subjects.filter((s) => s.locationId && geometryMap.has(s.locationId));
    const discussionSeconds = await getDiscussionSecondsForSubjects(located.map((s) => s.id));
    return located.map((s) => ({
        ...toSubjectRowBase(s, discussionSeconds),
        ...previewDescription(s.description),
        locationText: s.location?.text,
        locationType: s.location?.type,
        geometry: geometryMap.get(s.locationId!)!,
    }));
}

/** Located subjects (map pins) for the landing map, realm-scoped. Discussion time matches the
 *  subject page (getDiscussionSecondsForSubjects). Backs both /api/map/subjects and the initial load. */
export async function getMapSubjectsCached(realm: Realm, filters: MapSubjectFilters): Promise<MapSubjectRow[]> {
    return createCache(
        () => getMapSubjects(realm, filters),
        ['map-subjects', LANDING_ROW_VERSION, realm, subjectFilterKey(filters)],
        { revalidate: LANDING_SUBJECTS_TTL, tags: [landingSubjectsTag(realm)] },
    )();
}

/**
 * The most-discussed subjects of a realm over a date range — the landing map's ranking without
 * its located/non-located split, so "what was hot in the councils lately" is one query. Shares
 * the map's where-clause (released, officially supported cities, actually discussed) and its wire
 * fields, so the ordering agrees with what the map shows. Backs the MCP's hot-subjects tool.
 */
export async function getHotSubjectsCached(
    realm: Realm,
    filters: MapSubjectFilters,
    limit: number,
): Promise<HotSubjectRow[]> {
    return createCache(
        async () => {
            const subjects = await prisma.subject.findMany({
                where: buildMapSubjectWhere(realm, filters),
                include: mapSubjectInclude,
            });
            if (subjects.length === 0) return [];

            const discussionSeconds = await getDiscussionSecondsForSubjects(subjects.map((s) => s.id));
            return subjects
                .map((s): HotSubjectRow => ({ ...toSubjectRowBase(s, discussionSeconds), description: s.description }))
                .sort((a, b) => (b.discussionTimeSeconds ?? 0) - (a.discussionTimeSeconds ?? 0))
                .slice(0, limit);
        },
        ['hot-subjects', LANDING_ROW_VERSION, realm, subjectFilterKey(filters), String(limit)],
        { revalidate: LANDING_SUBJECTS_TTL, tags: [landingSubjectsTag(realm)] },
    )();
}

/** The query behind getGeneralSubjectsCached, uncached — see getMapSubjects. */
export async function getGeneralSubjects(realm: Realm, filters: MapSubjectFilters): Promise<GeneralCityRow[]> {
    const subjects = await prisma.subject.findMany({
        where: buildMapSubjectWhere(realm, { ...filters, located: false }),
        include: mapSubjectInclude,
    });
    if (subjects.length === 0) return [];

    const discussionSeconds = await getDiscussionSecondsForSubjects(subjects.map((s) => s.id));

    // Group by city.
    const byCity = new Map<string, MapSubjectPayload[]>();
    for (const s of subjects) {
        const list = byCity.get(s.cityId);
        if (list) list.push(s);
        else byCity.set(s.cityId, [s]);
    }

    // One centroid per city (PostGIS; City geometry is SRID 4326 → ST_X=lng, ST_Y=lat).
    // The city's display fields ride on the subject rows (see mapSubjectInclude).
    const centroids = await prisma.$queryRaw<{ id: string; lng: number; lat: number }[]>`
        SELECT id,
               ST_X(ST_Centroid(geometry)) AS lng,
               ST_Y(ST_Centroid(geometry)) AS lat
        FROM "City"
        WHERE id IN (${Prisma.join([...byCity.keys()])}) AND geometry IS NOT NULL
    `;
    const centroidMap = new Map(centroids.map((c) => [c.id, c]));

    return [...byCity.entries()]
        .map(([cityId, subs]): GeneralCityRow | null => {
            const c = centroidMap.get(cityId);
            if (!c) return null; // city without geometry → can't place a marker
            const rows = subs.map(
                (s): GeneralSubjectRow => ({ ...toSubjectRowBase(s, discussionSeconds), ...previewDescription(s.description) }),
            );
            return {
                cityId,
                cityName: rows[0].cityName,
                nameMunicipality: rows[0].nameMunicipality,
                logoImage: rows[0].logoImage,
                lng: Number(c.lng),
                lat: Number(c.lat),
                subjects: rows,
            };
        })
        .filter((c): c is GeneralCityRow => c !== null);
}

/** Non-located subjects grouped per municipality (+ city centroid), realm-scoped. Shares the
 *  where-clause and wire fields with getMapSubjectsCached. */
export async function getGeneralSubjectsCached(realm: Realm, filters: MapSubjectFilters): Promise<GeneralCityRow[]> {
    return createCache(
        () => getGeneralSubjects(realm, filters),
        ['general-subjects', LANDING_ROW_VERSION, realm, subjectFilterKey(filters)],
        { revalidate: LANDING_SUBJECTS_TTL, tags: [landingSubjectsTag(realm)] },
    )();
}

export async function getAllSubjects(): Promise<SubjectWithVoters[]> {
    try {
        const rows = await prisma.subject.findMany({
            include: {
                contributions: contributionsInclude,
                highlights: subjectHighlightsInclude,
                location: true,
                topic: true,
                introducedBy: introducedByInclude,
                decision: { select: subjectDecisionSelect },
                discussedIn: {
                    include: {
                        topic: true,
                    },
                },
                votes: votesInclude,
                attendance: attendanceInclude,
            },
        });
        return rows.map(withoutEditorIds);
    } catch (error) {
        console.error('Error fetching all subjects:', error);
        throw new Error('Failed to fetch all subjects');
    }
}

export async function getSubjectsForMeeting(cityId: string, councilMeetingId: string): Promise<SubjectWithVoters[]> {
    try {
        // First get the subjects with all relations using Prisma
        const rows = await prisma.subject.findMany({
            where: {
                cityId,
                councilMeetingId,
            },
            include: {
                contributions: contributionsInclude,
                introducedBy: introducedByInclude,
                highlights: subjectHighlightsInclude,
                location: true,
                topic: true,
                decision: { select: subjectDecisionSelect },
                discussedIn: {
                    include: {
                        topic: true,
                    },
                },
                votes: votesInclude,
                attendance: attendanceInclude,
            },
            orderBy: [...SUBJECT_ADDED_ORDER],
        });

        const subjects = rows.map(withoutEditorIds);

        // Then get the coordinates for locations that exist
        const locationIds = subjects.flatMap(s => s.location ? [s.location.id] : []);

        if (locationIds.length > 0) {
            const locationCoordinates = await prisma.$queryRaw<Array<{ id: string; x: number; y: number }>>`
                SELECT id, ST_X(coordinates::geometry) as x, ST_Y(coordinates::geometry) as y
                FROM "Location"
                WHERE id = ANY(${locationIds}::text[])
                AND type = 'point'
            `;
            const coordinatesByLocationId = new Map(locationCoordinates.map(l => [l.id, l]));

            // Merge coordinates into the subjects
            return subjects.map(subject => ({
                ...subject,
                location: subject.location
                    ? {
                        ...subject.location,
                        coordinates: coordinatesByLocationId.get(subject.location.id),
                    }
                    : null,
            }));
        }

        return subjects;
    } catch (error) {
        console.error('Error fetching subjects for meeting:', error);
        throw new Error('Failed to fetch subjects for meeting');
    }
}

/**
 * Get a single subject with all its relations
 */
export async function getSubject(subjectId: string): Promise<SubjectWithVoters | null> {
    try {
        const row = await prisma.subject.findUnique({
            where: {
                id: subjectId,
            },
            include: {
                contributions: contributionsInclude,
                introducedBy: introducedByInclude,
                highlights: subjectHighlightsInclude,
                location: true,
                topic: true,
                decision: { select: subjectDecisionSelect },
                discussedIn: {
                    include: {
                        topic: true,
                    },
                },
                votes: votesInclude,
                attendance: attendanceInclude,
            },
        });

        const subject = row && withoutEditorIds(row);
        if (!subject || !subject.location) {
            return subject;
        }

        // Get coordinates if the subject has a location
        const locationCoordinates = await prisma.$queryRaw<Array<{ id: string; x: number; y: number }>>`
            SELECT id, ST_X(coordinates::geometry) as x, ST_Y(coordinates::geometry) as y
            FROM "Location"
            WHERE id = ${subject.location.id}
            AND type = 'point'
        `;

        // Return the subject with location coordinates if available
        return {
            ...subject,
            location: {
                ...subject.location,
                coordinates: locationCoordinates[0],
            },
        };
    } catch (error) {
        console.error('Error fetching subject:', error);
        throw new Error('Failed to fetch subject');
    }
}

/**
 * Extract utterance IDs from contribution references for highlight creation
 * @param contributions - Array of speaker contributions
 * @returns Deduplicated array of utterance IDs
 */
export function extractUtteranceIdsFromContributions(
    contributions: { text: string }[]
): string[] {
    const allIds: string[] = [];
    for (const contribution of contributions) {
        const ids = extractUtteranceIds(contribution.text);
        allIds.push(...ids);
    }
    return [...new Set(allIds)]; // Deduplicate
}

/**
 * Get all utterances tagged with a subject for debugging, with the city that
 * the caller checks the admin right on. `null` when the subject does not exist.
 */
export async function getUtterancesForSubject(subjectId: string) {
    const subject = await prisma.subject.findUnique({ where: { id: subjectId }, select: { cityId: true } });
    if (!subject) return null;

    const utterances = await prisma.utterance.findMany({
        where: {
            discussionSubjectId: subjectId,
            discussionStatus: {
                in: ['SUBJECT_DISCUSSION', 'PROCEDURAL_VOTE', 'VOTE']
            }
        },
        select: {
            id: true,
            text: true,
            startTimestamp: true,
            endTimestamp: true,
            discussionStatus: true,
            speakerSegment: {
                select: {
                    speakerTag: {
                        select: {
                            label: true,
                            person: {
                                select: {
                                    name: true
                                }
                            }
                        }
                    }
                }
            }
        },
        orderBy: {
            startTimestamp: 'asc'
        }
    });

    return { cityId: subject.cityId, utterances };
}

/** What the illustration prompt is built from: the text, and the city the scene is set in. `null` when the subject does not exist. */
export async function getSubjectPromptInput(subjectId: string) {
    return prisma.subject.findUnique({
        where: { id: subjectId },
        select: { name: true, description: true, councilMeeting: { select: { city: { select: { name: true, name_en: true, realm: true } } } } },
    });
}

/**
 * The subjects a person spoke on most recently, newest meeting first, from
 * released meetings only: for a reader with no session, such as the person's
 * OG image, which is public and cached whoever asked for it.
 */
export async function getLatestSubjectsForSpeaker(personId: string, take: number) {
    // A subject with several contributions by the same speaker repeats; a few more rows cover that.
    const contributions = await prisma.speakerContribution.findMany({
        where: { speakerId: personId, subject: { councilMeeting: { released: true } } },
        select: { subject: { select: { id: true, name: true, topic: { select: { colorHex: true, icon: true } } } } },
        orderBy: [{ subject: { councilMeeting: { dateTime: 'desc' } } }, { order: 'asc' }],
        take: take * 4,
    });
    const subjects = new Map(contributions.map(({ subject }) => [subject.id, subject]));
    return [...subjects.values()].slice(0, take);
}

/** Whether the public may see a subject: its meeting released and its city public, by its status
 *  or through a secondary body (#829). The image route reads it; the rule is publicMeetingWhere,
 *  the one the queries apply. `null` when the subject does not exist. */
export async function subjectIsPublic(subjectId: string): Promise<{ cityId: string; councilMeetingId: string; public: boolean } | null> {
    const row = await prisma.subject.findUnique({ where: { id: subjectId }, select: { cityId: true, councilMeetingId: true } });
    if (!row) return null;
    const isPublicRow = (await prisma.subject.count({ where: { id: subjectId, councilMeeting: publicMeetingWhere(null, ALL_SCOPE) } })) > 0;
    return { cityId: row.cityId, councilMeetingId: row.councilMeetingId, public: isPublicRow };
}

const publicSubjectDescriptionSelect = { description: true } satisfies Prisma.SubjectSelect;

/**
 * A public subject's description, in markdown, for the route that serves the landing card the
 * full description. The rule is the one the map's own queries apply (see publicMeetingWhere): a
 * released meeting of a public city on `realm`. `null` for anything else — a missing id, an unreleased
 * meeting, a city that is not public, or a city of another realm, which an id must not read
 * across (city pages are tenant-isolated).
 */
export async function getPublicSubjectDescription(subjectId: string, realm: Realm): Promise<string | null> {
    const row = await prisma.subject.findFirst({
        where: { id: subjectId, councilMeeting: publicMeetingWhere(realm, ALL_SCOPE) },
        select: publicSubjectDescriptionSelect,
    });
    return row?.description ?? null;
}

export async function subjectExists(subjectId: string): Promise<boolean> {
    const row = await prisma.subject.findUnique({ where: { id: subjectId }, select: { id: true } });
    return row !== null;
}

export async function getSubjectIdsForMeeting(cityId: string, councilMeetingId: string): Promise<string[]> {
    const rows = await prisma.subject.findMany({
        where: { cityId, councilMeetingId },
        select: { id: true },
    });
    return rows.map((row) => row.id);
}

/** The distinct meetings the given subjects belong to. Used to re-derive every meeting an edit of a reading touched. */
export async function getMeetingsOfSubjects(subjectIds: string[]): Promise<{ cityId: string; councilMeetingId: string }[]> {
    const rows = await prisma.subject.findMany({
        where: { id: { in: subjectIds } },
        select: { cityId: true, councilMeetingId: true },
    });
    const meetings = new Map(rows.map(row => [`${row.cityId}/${row.councilMeetingId}`, row]));
    return [...meetings.values()];
}

/** What the image backfill ranks a subject on — the same signals the landing feeds the ranker. */
export type SubjectImageBackfillRow = {
    id: string;
    cityId: string;
    meetingDate: Date;
    adminBodyType: AdministrativeBodyType | null;
    discussionSeconds: number;
    hasLocation: boolean;
};

/** Under PostgreSQL's 65535 bind parameters; the discussion-time query spends one per subject. */
const MAX_BACKFILL_WINDOW = 60_000;

/**
 * The newest `take` subjects the landing can show, at most MAX_BACKFILL_WINDOW
 * of them. Newest first because the ranker weighs recency most; bounded
 * because the discussion-time query binds one parameter per id.
 */
export async function getSubjectsForImageBackfill(options: { cityId?: string; monthsBack?: number; take: number }): Promise<SubjectImageBackfillRow[]> {
    const rows = await prisma.subject.findMany({
        where: buildMapSubjectWhere(null, {
            cityIds: options.cityId ? [options.cityId] : undefined,
            monthsBack: options.monthsBack,
            allTime: options.monthsBack === undefined,
        }),
        select: {
            id: true,
            cityId: true,
            locationId: true,
            councilMeeting: { select: { dateTime: true, administrativeBody: { select: { type: true } } } },
        },
        orderBy: { councilMeeting: { dateTime: 'desc' } },
        take: Math.min(options.take, MAX_BACKFILL_WINDOW),
    });
    const discussionSeconds = await getDiscussionSecondsForSubjects(rows.map((row) => row.id));
    return rows.map((row) => ({
        id: row.id,
        cityId: row.cityId,
        meetingDate: row.councilMeeting.dateTime,
        adminBodyType: row.councilMeeting.administrativeBody?.type ?? null,
        discussionSeconds: discussionSeconds.get(row.id) ?? 0,
        hasLocation: row.locationId !== null,
    }));
}
