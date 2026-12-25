import prisma from '@/lib/db/prisma';
import { Prisma, DiscussionStatus, type Realm, type AdministrativeBodyType, type AuthorityType, type CouncilMeeting, type MeetingFormat, type MeetingScheduleStatus } from '@prisma/client';
import { noRecordingReason, takesPlace } from '@/lib/meetingLifecycleRules';
import { stageSignalsFromPreview } from '@/lib/meetingStage';
import { searchInRealm } from '@/lib/search/core';
import { claimSharedBudget } from '@/lib/rate-limit/publicWork';
import { openDateRange } from '@/lib/search/dateRange';
import { getCities, getCity, getListedCityAtPoint } from '@/lib/db/cities';
import { getCityAuthoritiesInRealm } from '@/lib/db/cityAuthority';
import { getHotSubjectsNearPoint, withDistances } from '@/lib/hotSubjects';
import { countCouncilMeetings, getCouncilMeetingsWithSubjectPreview, type MeetingListOptions } from '@/lib/db/meetingsList';
import { meetingListTier, type TierScope } from '@/lib/utils/bodyTier';
import { pageSlice, paginationOf } from '@/lib/zod-schemas/listQuery';
import { resolveDateRange } from '@/lib/dates/dayBounds';
import { getPerson, listPeopleOfCity, type PersonWithRelations } from '@/lib/db/people';
import { getPartiesForCity, getParty } from '@/lib/db/parties';
import {
    getPublicAdministrativeBodiesForCity,
    getEditableAdministrativeBodiesDirect,
    getAdministrativeBodiesWithPublicMeetings,
} from '@/lib/db/administrativeBodies';
import { getSubject, getDiscussionSecondsForSubjects, getHotSubjectsCached } from '@/lib/db/subject';
import { cityBaseUrl, currentBaseUrl, currentRealm, rememberCityRealm } from './realm-context';
import { REALMS } from '@/lib/realm';
import { requireRealmRight } from './adminAccess';
import { listCitiesWithCounts, getCityBoundarySummary } from '@/lib/db/citiesAdmin';
import type { CityProfile } from './citySchemas';
import type { CityWithCounts } from '@/lib/db/cities';
import type { CityBoundarySummary } from '@/lib/zod-schemas/city';
import { getTranscript } from '@/lib/db/transcript';
import { getMeetingTaskStatus } from '@/lib/db/tasks';
import { getFixFromMinutesReport, getTasksForMeetingDirect, type MeetingTaskRow } from '@/lib/db/tasksInternal';
import { normalizeText } from '@/lib/utils';
import { NEWS_PHASES, type NewsPhase } from '@/lib/notifications/freshness';
import { getTaskNotificationOutcome } from '@/lib/notifications/meetingNotifications';
import { notificationOutcomeEn } from '@/lib/notifications/outcomeTextEn';
import { mcpTaskSummary } from './taskSummary';
import { upsertHighlightCore, canUserEditCity, canActorManageHighlight, getUserCityRights, type UserCityRights } from '@/lib/db/highlights-core';
import { loadActor } from '@/lib/auth/grants.server';
import { emptyReach } from '@/lib/auth/rights';
import { requestGenerateHighlightCore } from '@/lib/tasks/generateHighlight-core';
import { NotFoundError, UnauthorizedError, BadRequestError, ForbiddenError } from '@/lib/api/errors';
import { canSeeUnreleased, requirePublicTranscript, requireVisibleMeeting } from './gate';
import { assertCitiesInRealm, requireCityBodies, requireRealmBodies, requireRealmCity } from './realmGuards';
import { getRoleLabelAt } from '@/lib/utils/roles';
import { getRoleTitles } from '@/i18n/roleTitles';
import { CITY_SETTINGS_KEYS, publicAdministrativeBodyRelation, roleWithRelationsInclude } from '@/lib/db/types';
import { pickFields } from '@/lib/utils/pickFields';
import { getTranslations } from 'next-intl/server';
import {
    renderOptionsFromRequestBody,
    resolveRenderOptions,
    sameRenderOptions,
    toGenerateOptions,
    type HighlightRenderOptions,
} from './render';
import type { McpIdentity } from './auth';
import { isCustomer } from "@/lib/cityStatus";
import { meetingDisplayName, meetingLabel, meetingLabelInCity } from '@/lib/meetingName';
import { getCityTimezone } from '@/lib/db/cityTimezone';
import { originalScheduledDate, originalScheduledDates } from '@/lib/db/meetingLifecycle';
import { publicRecordFields } from '@/lib/meetingPublic';
import { topicLabelKey } from '@/lib/zod-schemas/topic';
import { SUBJECT_AGENDA_ORDER } from '@/lib/db/subjectOrder';

/** Built per request: the hint must point at the host the caller is using. */
function authHint(): string {
    return `Authentication required: create a personal MCP URL at ${currentBaseUrl()}/mcp, or use the token of a machine account, and reconnect with it to create highlights.`;
}

/**
 * Absolute URLs for the city's content: on the origin this request arrived on
 * — a connector added from opencouncil.fr must cite .fr links, never .gr ones
 * — or, for a city of another realm that a superadmin reached, on that realm's
 * domain (cityBaseUrl).
 */
const urls = {
    city: (cityId: string) => `${cityBaseUrl(cityId)}/${cityId}`,
    meeting: (cityId: string, meetingId: string) => `${cityBaseUrl(cityId)}/${cityId}/${meetingId}`,
    subject: (cityId: string, meetingId: string, subjectId: string) =>
        `${cityBaseUrl(cityId)}/${cityId}/${meetingId}/subjects/${subjectId}`,
    person: (cityId: string, personId: string) => `${cityBaseUrl(cityId)}/${cityId}/people/${personId}`,
    party: (cityId: string, partyId: string) => `${cityBaseUrl(cityId)}/${cityId}/parties/${partyId}`,
    highlights: (cityId: string, meetingId: string) => `${cityBaseUrl(cityId)}/${cityId}/${meetingId}/highlights`,
    /**
     * Deep-link to the moment something was said. Only the transcript page
     * scrolls to the utterance at ?t=; the meeting page shows its overview.
     */
    moment: (cityId: string, meetingId: string, seconds: number) =>
        `${cityBaseUrl(cityId)}/${cityId}/${meetingId}/transcript?t=${Math.floor(seconds)}`,
};

/** Turn contribution markdown ("[text](REF:UTTERANCE:id)") into plain text. */
function stripRefLinks(text: string): string {
    return text.replace(/\[([^\]]*)\]\(REF:[^)]*\)/g, '$1');
}

function truncate(text: string, maxChars: number): string {
    return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/**
 * unstable_cache revives Dates as ISO strings on cache hits, so date values
 * coming off cached queries arrive as either — accept both, always.
 */
function isoDate(date: Date | string): string {
    return new Date(date).toISOString().slice(0, 10);
}

/**
 * The one wire shape for a subject appearing in a list (search results,
 * list_hot_subjects, list_nearby_subjects). Each tool spreads this and appends
 * its single tool-specific field (score / discussionSeconds / distanceMeters),
 * so a consumer parsing "a subject" sees the same record — same fields, same
 * nullability, same date format — regardless of which tool produced it.
 * get_subject is the detail shape and deliberately different.
 */
function subjectSummary(subject: {
    id: string;
    name: string;
    description: string;
    cityId: string;
    cityName: string;
    /** A region is a city row: the kind says whose council discussed the subject. */
    authorityType: AuthorityType;
    meetingId: string;
    meetingDate: Date | string | null;
    meetingName: string | null;
    administrativeBody: string | null;
    topic: string | null;
}) {
    return {
        id: subject.id,
        title: subject.name,
        snippet: truncate(subject.description, 300),
        cityId: subject.cityId,
        cityName: subject.cityName,
        authorityType: subject.authorityType,
        meetingId: subject.meetingId,
        meetingDate: subject.meetingDate != null ? isoDate(subject.meetingDate) : null,
        meetingName: subject.meetingName,
        administrativeBody: subject.administrativeBody,
        topic: subject.topic,
        url: urls.subject(subject.cityId, subject.meetingId, subject.id),
    };
}

function mapRoles(person: PersonWithRelations) {
    return person.roles.map(role => ({
        name: role.name,
        name_en: role.name_en,
        isHead: role.isHead,
        party: role.party?.name ?? null,
        administrativeBody: role.administrativeBody?.name ?? null,
        startDate: role.startDate ? isoDate(role.startDate) : null,
        endDate: role.endDate ? isoDate(role.endDate) : null,
    }));
}

// --- Cities ---------------------------------------------------------------

/**
 * The public cities of the connection's realm. An admin of a realm (a
 * superadmin administers every one) may name it and include the cities that
 * are not public yet: adding a city starts by checking that it does not
 * exist already.
 */
export async function mcpListCities(identity: McpIdentity, args: { realm?: Realm; includePending?: boolean } = {}) {
    const widened = args.realm !== undefined || args.includePending === true;
    const realm = args.realm ?? currentRealm();
    if (widened) await requireRealmRight(identity, 'admin', realm);
    const cities = args.includePending ? await listCitiesWithCounts({ realm }) : await getCities({}, realm);
    cities.forEach((city) => rememberCityRealm(city.id, realm));
    return {
        ...(widened && { realm }),
        cities: cities.map(city => ({
            id: city.id,
            name: city.name,
            name_en: city.name_en,
            municipality: city.name_municipality,
            authorityType: city.authorityType,
            officialSupport: isCustomer(city.status),
            ...(args.includePending && { status: city.status, language: city.language }),
            counts: {
                meetings: city._count.councilMeetings,
                people: city._count.persons,
                parties: city._count.parties,
            },
            url: urls.city(city.id),
        })),
    };
}

/** What an assistant must know about a meeting that does not take place on its date. */
const SCHEDULE_STATUS_NOTES = {
    scheduled: null,
    cancelled: 'This meeting was cancelled: it did not take place. Its agenda is the whole record.',
    postponed: 'This meeting was postponed: it did not take place on this date. The new meeting, once published, '
        + 'carries postponedFromDate.',
} as const satisfies Record<MeetingScheduleStatus, string | null>;

export async function mcpGetCity(cityId: string, identity: McpIdentity): Promise<CityProfile> {
    await requireRealmCity(cityId);
    const [city, boundary] = await Promise.all([
        getCity(cityId),
        getCityBoundarySummary(cityId),
    ]);
    if (!city) throw new NotFoundError('City not found');
    return projectCityProfile(city, boundary, identity);
}

/** Shared projection for a read or the city snapshot captured by a write. */
export async function projectCityProfile(city: CityWithCounts, boundary: CityBoundarySummary | null, identity: McpIdentity): Promise<CityProfile> {
    const cityId = city.id;
    // Two rights on the city, and a body grant passes neither: `drafts.read`
    // for the bodies whose meetings are all drafts, `admin` for the settings.
    const [parties, seesDrafts, canEdit] = await Promise.all([
        getPartiesForCity(cityId),
        canSeeUnreleased(identity, cityId),
        identity ? canUserEditCity(identity.userId, cityId, 'admin') : false,
    ]);

    // The bodies carry the ids list_meetings filters by, so a body whose
    // meetings are all drafts would be a dead filter option for anyone who
    // cannot see drafts — offer it only to the callers who can.
    const administrativeBodies = seesDrafts
        ? await getPublicAdministrativeBodiesForCity(cityId)
        : await getAdministrativeBodiesWithPublicMeetings(cityId);
    // A caller reads every setting that it may change, and nobody else gets them.
    const admin = canEdit
        ? { settings: pickFields(city, CITY_SETTINGS_KEYS), administrativeBodies: await getEditableAdministrativeBodiesDirect(cityId) }
        : undefined;

    return {
        id: city.id,
        name: city.name,
        name_en: city.name_en,
        name_municipality: city.name_municipality,
        name_municipality_en: city.name_municipality_en,
        municipality: city.name_municipality,
        authorityType: city.authorityType,
        realm: city.realm,
        status: city.status,
        language: city.language,
        timezone: city.timezone,
        boundary,
        officialSupport: isCustomer(city.status),
        counts: {
            meetings: city._count.councilMeetings,
            people: city._count.persons,
            parties: city._count.parties,
        },
        administrativeBodies: administrativeBodies.map(body => ({
            id: body.id,
            name: body.name,
            name_en: body.name_en,
            type: body.type,
            tier: body.tier,
        })),
        parties: parties.map(party => ({
            id: party.id,
            name: party.name,
            name_en: party.name_en,
            url: urls.party(cityId, party.id),
        })),
        url: urls.city(city.id),
        ...(admin && { admin }),
    };
}

// --- People & parties -----------------------------------------------------

export async function mcpListPeople(cityId: string, activeOnly: boolean, tier?: TierScope) {
    await requireRealmCity(cityId);
    const people = await listPeopleOfCity(cityId, { scope: { tier }, activeRolesOnly: activeOnly });
    return {
        people: people.map(person => ({
            id: person.id,
            name: person.name,
            name_en: person.name_en,
            roles: mapRoles(person),
            url: urls.person(cityId, person.id),
        })),
    };
}

export async function mcpGetPerson(personId: string) {
    const person = await getPerson(personId);
    if (!person) throw new NotFoundError('Person not found');
    await requireRealmCity(person.cityId);

    return {
        id: person.id,
        name: person.name,
        name_en: person.name_en,
        cityId: person.cityId,
        profileUrl: person.profileUrl,
        roles: mapRoles(person),
        url: urls.person(person.cityId, person.id),
    };
}

export async function mcpGetParty(partyId: string) {
    const party = await getParty(partyId);
    if (!party) throw new NotFoundError('Party not found');
    await requireRealmCity(party.cityId);

    return {
        id: party.id,
        name: party.name,
        name_en: party.name_en,
        cityId: party.cityId,
        people: party.people.map(person => ({
            id: person.id,
            name: person.name,
            url: urls.person(party.cityId, person.id),
        })),
        url: urls.party(party.cityId, party.id),
    };
}

// --- Meetings -------------------------------------------------------------

/**
 * A meeting is summarized into subjects only after it is transcribed, so a
 * meeting with no subjects can still carry the full verbatim record — and an
 * agent that reads an empty agenda as "nothing here" misses it. This answers
 * only whether any segment exists, never how many. The list below reads the
 * same fact from the segment count its projection already carries.
 */
async function hasTranscript(cityId: string, meetingId: string): Promise<boolean> {
    const segment = await prisma.speakerSegment.findFirst({
        where: { cityId, meetingId },
        select: { id: true },
    });
    return segment !== null;
}

export async function mcpListMeetings(
    cityId: string,
    options: {
        page: number;
        pageSize: number;
        from?: string;
        to?: string;
        timeFilter?: 'upcoming' | 'past';
        tier?: TierScope;
        administrativeBodyIds?: string[];
        administrativeBodyTypes?: AdministrativeBodyType[];
    },
    identity: McpIdentity
) {
    const locale = REALMS[await requireRealmCity(cityId)].defaultLocale;
    if (options.administrativeBodyIds?.length) {
        await requireCityBodies(cityId, options.administrativeBodyIds);
    }
    // The card projection, not the full include: this list reports how many
    // subjects a meeting has, never what they say, and the full one reads every
    // subject's description and context to answer that. The projection counts
    // segments per listed meeting anyway, so hasTranscript reads that count
    // instead of the semi-join it used to run for itself.
    // The tool takes calendar days, inclusive, as the REST list does.
    const timezone = await getCityTimezone(cityId);
    const { from, to } = resolveDateRange({
        from: options.from ? { kind: 'day', day: options.from } : undefined,
        to: options.to ? { kind: 'day', day: options.to } : undefined,
    }, timezone);
    const includeUnreleased = await canSeeUnreleased(identity, cityId);
    const selection: MeetingListOptions = {
        includeUnreleased,
        from,
        to,
        timeFilter: options.timeFilter,
        scope: { tier: meetingListTier(options.tier, includeUnreleased), ids: options.administrativeBodyIds, types: options.administrativeBodyTypes },
    };
    const [meetings, total] = await Promise.all([
        getCouncilMeetingsWithSubjectPreview(cityId, { ...selection, page: options.page, pageSize: options.pageSize }),
        countCouncilMeetings(cityId, selection),
    ]);

    // The same evidence of a summary as mcpGetMeeting: the stage rule, plus
    // the tagged discussion time — one aggregate over the page's subjects.
    const [postponedFromDates, discussionSeconds] = await Promise.all([
        originalScheduledDates(cityId, meetings),
        getDiscussionSecondsForSubjects(meetings.flatMap(meeting => meeting.subjects.map(subject => subject.id))),
    ]);
    return {
        meetings: meetings.map(meeting => ({
            id: meeting.id,
            name: meetingLabel(meeting, locale, timezone),
            title: meetingDisplayName(meeting, locale, timezone),
            dateTime: meeting.dateTime.toISOString(),
            administrativeBody: meeting.administrativeBody?.name ?? null,
            ...publicRecordFields(meeting, postponedFromDates.get(meeting.id) ?? null),
            released: meeting.released,
            subjectCount: meeting.subjects.length,
            hasTranscript: meeting._count.speakerSegments > 0,
            summarized: stageSignalsFromPreview(meeting).summarized
                || meeting.subjects.some(subject => (discussionSeconds.get(subject.id) ?? 0) > 0),
            url: urls.meeting(cityId, meeting.id),
        })),
        pagination: paginationOf(total, options.page, options.pageSize),
    };
}

/**
 * What an agent must know before it reads the agenda as the record. Two
 * shapes mislead it: an empty agenda looks like an empty meeting, and an
 * agenda copied from the agenda document looks like the record of the
 * meeting. In both the transcript is usually there and only the summarization
 * step has not run.
 */
function meetingNote(
    meeting: { scheduleStatus: MeetingScheduleStatus; format: MeetingFormat | null; noRecording: boolean; dateTime: Date; subjects: unknown[] },
    transcribed: boolean,
    summarized: boolean
): string | null {
    if (!takesPlace(meeting)) return SCHEDULE_STATUS_NOTES[meeting.scheduleStatus];
    if (meeting.subjects.length > 0) {
        if (!transcribed || summarized) return null;
        return 'The subjects below come from the agenda document only: the meeting is transcribed but not '
            + 'summarized yet, so no subject carries discussion time, contributions, a decision or the items '
            + 'raised before the agenda (προ ημερησίας). Everything that was said is in get_transcript — '
            + 'personId for one person\'s words, query for a word or a name. Never report an item as absent '
            + 'from this meeting on the strength of this list.';
    }
    if (transcribed) {
        return 'This meeting has no subjects because it has not been summarized yet — not because nothing was said. '
            + 'The full verbatim transcript is available: read it with get_transcript (add includeUtteranceIds to '
            + 'pick utterances for a highlight). Summarize it yourself from the transcript rather than reporting '
            + 'the meeting as empty.';
    }
    if (meeting.dateTime > new Date()) {
        return 'This meeting has not been held yet, so there is nothing to read beyond the agenda document at agendaUrl.';
    }
    if (noRecordingReason(meeting) === 'byCirculation') {
        return 'This meeting was held by circulation: the members voted in writing, so it has no recording and no '
            + 'transcript. Read the agenda document at agendaUrl; its decisions are on Diavgeia.';
    }
    if (noRecordingReason(meeting) === 'notRecorded') {
        return 'This meeting was held with no recording: the body marked it so, and there is no transcript. '
            + 'Read the agenda document at agendaUrl.';
    }
    return 'This meeting was held, but no transcript has been produced for it. Its recording may still be '
        + 'processing, or the meeting may never have been recorded.';
}

/**
 * The task rows as the tools report them. The newest succeeded fixFromMinutes
 * run carries its report: the operator reads there what the minutes changed
 * and which speakers the methods disagree on (#876).
 */
async function summarizeMeetingTasks(tasks: MeetingTaskRow[]) {
    const newestMinutesRun = tasks.find(task => task.type === 'fixFromMinutes' && task.status === 'succeeded');
    const report = newestMinutesRun ? await getFixFromMinutesReport(newestMinutesRun.id) : null;
    return tasks.map(task => ({
        ...mcpTaskSummary(task),
        ...(task.id === newestMinutesRun?.id && report && { report }),
    }));
}

export async function mcpGetMeeting(cityId: string, meetingId: string, identity: McpIdentity) {
    const visible = await requireVisibleMeeting(cityId, meetingId, identity);

    const meeting = await prisma.councilMeeting.findUnique({
        where: { cityId_id: { cityId, id: meetingId } },
        include: {
            administrativeBody: publicAdministrativeBodyRelation,
            city: { select: { timezone: true } },
            subjects: {
                orderBy: [...SUBJECT_AGENDA_ORDER],
                include: { topic: true, location: true, _count: { select: { contributions: true } } },
            },
        },
    });
    if (!meeting) throw new NotFoundError('Meeting not found');

    // How long each subject was actually debated — the best available proxy for
    // how significant it was, since agenda order says nothing about weight.
    // The task list is administration: it names failures and the answers of
    // the task server. The same people who see the drafts of a city see it.
    const [discussionSeconds, transcribed, taskStatus, tasks] = await Promise.all([
        getDiscussionSecondsForSubjects(meeting.subjects.map(s => s.id)),
        hasTranscript(cityId, meetingId),
        getMeetingTaskStatus(cityId, meetingId),
        Promise.resolve(visible.editor ?? canSeeUnreleased(identity, cityId))
            .then(async editor => editor && identity
                ? getTasksForMeetingDirect(cityId, meetingId, { superadmin: (await loadActor(identity.userId))?.isSuperAdmin ?? false })
                : null),
    ]);
    // The rule of the public meeting stage (stageSignalsFromMeetingData in
    // lib/meetingStage.ts): a succeeded summarize task, or the marks the
    // summarization step writes — meetings processed before task tracking
    // have no task row. The tagged discussion time is already in hand, so it
    // counts too: an old import whose subjects drew no contribution text is
    // still summarized when any of them was discussed.
    const summarized = taskStatus.summarize
        || meeting.subjects.some(subject => subject._count.contributions > 0)
        || [...discussionSeconds.values()].some(seconds => seconds > 0);
    const note = meetingNote(meeting, transcribed, summarized);

    // Location coordinates for mapped subjects. Centroids, not ST_X/ST_Y of
    // the raw geometry: locations can be lines or polygons. Raw SQL because
    // the geometry column is an Unsupported() type.
    const locationIds = [...new Set(meeting.subjects.map(s => s.locationId).filter((id): id is string => id !== null))];
    const centroids = new Map<string, { lng: number; lat: number }>();
    if (locationIds.length > 0) {
        const rows = await prisma.$queryRaw<Array<{ id: string; lng: number; lat: number }>>`
            SELECT id, ST_X(ST_Centroid(coordinates)) AS lng, ST_Y(ST_Centroid(coordinates)) AS lat
            FROM "Location" WHERE id IN (${Prisma.join(locationIds)})`;
        for (const row of rows) centroids.set(row.id, { lng: row.lng, lat: row.lat });
    }

    return {
        id: meeting.id,
        cityId,
        name: meetingLabelInCity(meeting, visible.locale),
        title: meetingDisplayName(meeting, visible.locale, meeting.city.timezone),
        dateTime: meeting.dateTime.toISOString(),
        administrativeBody: meeting.administrativeBody?.name ?? null,
        ...publicRecordFields(meeting, await originalScheduledDate(cityId, meetingId)),
        youtubeUrl: meeting.youtubeUrl,
        agendaUrl: meeting.agendaUrl,
        hasTranscript: transcribed,
        summarized,
        released: visible.released,
        // For the administrators who see the tasks: the minutes that the next
        // fixFromMinutes reads (#876). Not for readers: a municipality can hand
        // us minutes it does not publish.
        ...(tasks && {
            municipalMinutesUrl: meeting.municipalMinutesUrl,
            tasks: await summarizeMeetingTasks(tasks),
            // What processAgenda and summarize would do with email if they succeeded now, read before start_task.
            notifications: Object.fromEntries(await Promise.all((Object.keys(NEWS_PHASES) as NewsPhase[]).map(async (phase) =>
                [phase, notificationOutcomeEn(await getTaskNotificationOutcome(cityId, meetingId, phase), phase)]))),
        }),
        ...(note && { note }),
        subjects: meeting.subjects.map(subject => ({
            id: subject.id,
            name: subject.name,
            agendaItemIndex: subject.agendaItemIndex,
            nonAgendaReason: subject.nonAgendaReason,
            topic: subject.topic?.name ?? null,
            discussionSeconds: Math.round(discussionSeconds.get(subject.id) ?? 0),
            description: truncate(subject.description, 200),
            location: subject.location
                ? {
                    text: subject.location.text,
                    ...(centroids.get(subject.location.id) ?? {}),
                }
                : null,
            url: urls.subject(cityId, meeting.id, subject.id),
        })),
        url: urls.meeting(cityId, meeting.id),
    };
}

// --- Subjects -------------------------------------------------------------

export async function mcpGetSubject(subjectId: string, identity: McpIdentity) {
    const subject = await getSubject(subjectId);
    if (!subject) throw new NotFoundError('Subject not found');
    const meeting = await requireVisibleMeeting(
        subject.cityId,
        subject.councilMeetingId,
        identity
    );
    const meetingDate = meeting.dateTime;
    // Speaker role labels ride along with quoted speech so consumers copy titles
    // instead of guessing them. The label is the site's own (getRoleLabelAt), as
    // of the meeting date, in the UI language of the city's realm.
    const t = await getRoleTitles(meeting.roleCity, meeting.locale);

    return {
        id: subject.id,
        name: subject.name,
        description: subject.description,
        cityId: subject.cityId,
        meetingId: subject.councilMeetingId,
        // Which body met, and when — denormalized so consumers never have to
        // fetch the meeting just to say «Δημοτική Επιτροπή» instead of
        // guessing (and getting) the wrong body.
        meetingName: meeting.name,
        meetingDate: isoDate(meetingDate),
        administrativeBody: meeting.administrativeBody?.name ?? null,
        agendaItemIndex: subject.agendaItemIndex,
        withdrawn: subject.withdrawn,
        nonAgendaReason: subject.nonAgendaReason,
        topic: subject.topic?.name ?? null,
        location: subject.location?.text ?? null,
        introducedBy: subject.introducedBy
            ? {
                id: subject.introducedBy.id,
                name: subject.introducedBy.name,
                role: getRoleLabelAt(subject.introducedBy.roles, t, meetingDate),
            }
            : null,
        contributions: subject.contributions.map(contribution => ({
            speaker: contribution.speaker?.name ?? contribution.speakerName ?? 'Unknown',
            role: getRoleLabelAt(contribution.speaker?.roles, t, meetingDate),
            text: stripRefLinks(contribution.text),
        })),
        decision: subject.decision
            ? {
                title: subject.decision.title,
                ada: subject.decision.ada,
                protocolNumber: subject.decision.protocolNumber,
                pdfUrl: subject.decision.pdfUrl,
            }
            : null,
        // Votes are withheld until the extraction pipeline is reliable. The
        // site keeps showing them; the MCP API does not report them.
        url: urls.subject(subject.cityId, subject.councilMeetingId, subject.id),
    };
}

const SUBJECT_TRANSCRIPT_PAGE_SIZE = 150;

export async function mcpGetSubjectTranscript(subjectId: string, page: number, identity: McpIdentity) {
    const subject = await prisma.subject.findUnique({
        where: { id: subjectId },
        select: { id: true, name: true, cityId: true, councilMeetingId: true },
    });
    if (!subject) throw new NotFoundError('Subject not found');
    const visibleMeeting = await requireVisibleMeeting(
        subject.cityId,
        subject.councilMeetingId,
        identity
    );
    await requirePublicTranscript(visibleMeeting, subject.cityId, identity);
    const meetingDate = visibleMeeting.dateTime;
    const t = await getRoleTitles(visibleMeeting.roleCity, visibleMeeting.locale);

    const where: Prisma.UtteranceWhereInput = {
        discussionSubjectId: subjectId,
        discussionStatus: { in: [DiscussionStatus.SUBJECT_DISCUSSION, DiscussionStatus.PROCEDURAL_VOTE, DiscussionStatus.VOTE] },
    };

    const [total, utterances] = await Promise.all([
        prisma.utterance.count({ where }),
        prisma.utterance.findMany({
            where,
            orderBy: { startTimestamp: 'asc' },
            skip: (page - 1) * SUBJECT_TRANSCRIPT_PAGE_SIZE,
            take: SUBJECT_TRANSCRIPT_PAGE_SIZE,
            select: {
                id: true,
                text: true,
                startTimestamp: true,
                endTimestamp: true,
                speakerSegment: {
                    select: {
                        speakerTag: {
                            select: {
                                label: true,
                                person: {
                                    select: {
                                        id: true,
                                        name: true,
                                        roles: roleWithRelationsInclude,
                                    },
                                },
                            },
                        },
                    },
                },
            },
        }),
    ]);

    return {
        subjectId: subject.id,
        subjectName: subject.name,
        cityId: subject.cityId,
        meetingId: subject.councilMeetingId,
        pagination: paginationOf(total, page, SUBJECT_TRANSCRIPT_PAGE_SIZE),
        utterances: utterances.map(utterance => ({
            utteranceId: utterance.id,
            speaker: utterance.speakerSegment.speakerTag.person?.name
                ?? utterance.speakerSegment.speakerTag.label,
            role: getRoleLabelAt(utterance.speakerSegment.speakerTag.person?.roles, t, meetingDate),
            startSec: utterance.startTimestamp,
            endSec: utterance.endTimestamp,
            text: utterance.text,
            // Cite or preview the exact moment — the site's player seeks here.
            url: urls.moment(subject.cityId, subject.councilMeetingId, utterance.startTimestamp),
        })),
        url: urls.subject(subject.cityId, subject.councilMeetingId, subject.id),
    };
}

// --- Transcripts ----------------------------------------------------------

/**
 * Accent- and case-insensitive form for the transcript word filter. The
 * transcript writes the final sigma; a query typed in capitals or without
 * accents must still find it.
 */
function foldGreek(text: string): string {
    return normalizeText(text).replace(/ς/g, 'σ');
}

function segmentText(segment: { utterances: { text: string }[] }): string {
    return segment.utterances.map(u => u.text).join(' ');
}

const SNIPPET_RADIUS = 120;
const SNIPPETS_PER_SEGMENT = 3;

/**
 * The folded text with, for every folded position, the position in the
 * original it came from. Folding the whole string at once is the fold the
 * filter matched with, and it keeps the character count unless a combining
 * accent was stored on its own; only then is each character folded alone so
 * the positions can be mapped back.
 */
function foldWithOrigins(text: string): { folded: string; originOf: (index: number) => number } {
    const whole = foldGreek(text);
    if (whole.length === text.length) return { folded: whole, originOf: index => index };
    const origins: number[] = [];
    let folded = '';
    let offset = 0;
    for (const char of text) {
        const foldedChar = foldGreek(char);
        for (let i = 0; i < foldedChar.length; i++) origins.push(offset);
        folded += foldedChar;
        offset += char.length;
    }
    return { folded, originOf: index => origins[index] };
}

/**
 * Short windows around the first hits of the query terms, so a long segment
 * does not cost the agent its whole text to see where a word fell.
 */
function snippetsAround(text: string, terms: string[]): string[] {
    const { folded, originOf } = foldWithOrigins(text);
    const snippets: string[] = [];
    let from = 0;
    while (snippets.length < SNIPPETS_PER_SEGMENT) {
        const hits = terms.map(term => folded.indexOf(term, from)).filter(index => index >= 0);
        if (hits.length === 0) break;
        const hit = Math.min(...hits);
        const at = originOf(hit);
        const start = Math.max(0, at - SNIPPET_RADIUS);
        const end = Math.min(text.length, at + SNIPPET_RADIUS);
        snippets.push((start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''));
        // The next search starts where the window ended, in folded positions.
        from = hit + 1;
        while (from < folded.length && originOf(from) < end) from++;
    }
    return snippets;
}

export async function mcpGetTranscript(
    cityId: string,
    meetingId: string,
    options: { page: number; pageSize: number; includeUtteranceIds: boolean; personId?: string; query?: string },
    identity: McpIdentity
) {
    const visibleMeeting = await requireVisibleMeeting(cityId, meetingId, identity);
    await requirePublicTranscript(visibleMeeting, cityId, identity);
    const meetingDate = visibleMeeting.dateTime;
    const t = await getRoleTitles(visibleMeeting.roleCity, visibleMeeting.locale);

    const allSegments = await getTranscript(meetingId, cityId);

    // Speaker filter: "everything this councillor said in this meeting", which
    // is otherwise unreachable — a long meeting runs to 100+ transcript pages.
    // Scoped to the meeting's own municipality, so this can't confirm the
    // existence of people in other cities (or realms).
    let speakerName: string | null = null;
    if (options.personId) {
        const person = await prisma.person.findFirst({
            where: { id: options.personId, cityId },
            select: { name: true },
        });
        if (!person) throw new NotFoundError('Person not found in this city');
        speakerName = person.name;
    }
    const bySpeaker = options.personId
        ? allSegments.filter(segment => segment.speakerTag.personId === options.personId)
        : allSegments;

    // Word filter: "was X mentioned", "what was said about X". The search
    // index holds subject summaries, not the transcript, so a verbatim
    // mention is reachable only here.
    const terms = options.query ? foldGreek(options.query).split(/\s+/).filter(Boolean) : [];
    const segments = terms.length > 0
        ? bySpeaker.filter(segment => {
            const folded = foldGreek(segmentText(segment));
            return terms.every(term => folded.includes(term));
        })
        : bySpeaker;

    const pageSegments = pageSlice(segments, options.page, options.pageSize);

    // Resolve speaker names for the page's segments in one query
    const personIds = [...new Set(pageSegments.map(s => s.speakerTag.personId).filter((id): id is string => !!id))];
    const persons = await prisma.person.findMany({
        where: { id: { in: personIds } },
        select: { id: true, name: true, roles: roleWithRelationsInclude },
    });
    const personNames = new Map(persons.map(person => [person.id, person.name]));
    const personRoles = new Map(persons.map(person => [person.id, getRoleLabelAt(person.roles, t, meetingDate)]));

    return {
        cityId,
        meetingId,
        pagination: paginationOf(segments.length, options.page, options.pageSize),
        ...(options.personId && { speaker: speakerName }),
        ...(terms.length > 0 && { query: options.query }),
        segments: pageSegments.map(segment => ({
            speaker: (segment.speakerTag.personId && personNames.get(segment.speakerTag.personId))
                || segment.speakerTag.label,
            role: (segment.speakerTag.personId && personRoles.get(segment.speakerTag.personId)) || null,
            startSec: segment.startTimestamp,
            endSec: segment.endTimestamp,
            summary: segment.summary?.text ?? null,
            topics: segment.topicLabels.map(label => label.topic.name),
            text: segmentText(segment),
            url: urls.moment(cityId, meetingId, segment.startTimestamp),
            ...(terms.length > 0 && { snippets: snippetsAround(segmentText(segment), terms) }),
            ...(options.includeUtteranceIds && {
                utterances: segment.utterances.map(utterance => ({
                    utteranceId: utterance.id,
                    startSec: utterance.startTimestamp,
                    endSec: utterance.endTimestamp,
                    text: utterance.text,
                    url: urls.moment(cityId, meetingId, utterance.startTimestamp),
                })),
            }),
        })),
        url: urls.meeting(cityId, meetingId),
    };
}

// --- Search ---------------------------------------------------------------

/**
 * Resolve topic labels (Greek or English, as returned by every tool that
 * reports a topic) to the ids the search index filters on. Agents never see a
 * topic id, so the filter has to speak in labels; an unknown one answers with
 * the whole taxonomy rather than silently matching nothing.
 */
async function resolveTopicIds(labels: string[]): Promise<string[]> {
    const topics = await prisma.topic.findMany({
        where: { deprecated: false, realm: currentRealm() },
        select: { id: true, name: true, name_en: true },
    });

    const byLabel = new Map<string, string>();
    for (const topic of topics) {
        byLabel.set(topicLabelKey(topic.name), topic.id);
        byLabel.set(topicLabelKey(topic.name_en), topic.id);
    }

    const ids: string[] = [];
    const unknown: string[] = [];
    for (const label of labels) {
        const id = byLabel.get(topicLabelKey(label));
        if (id) ids.push(id);
        else unknown.push(label);
    }

    if (unknown.length > 0) {
        const available = [...new Set(topics.map(topic => topic.name))].sort().join(', ');
        throw new BadRequestError(`Unknown topic(s): ${unknown.join(', ')}. Available topics: ${available}`);
    }

    return ids;
}

/**
 * The note of a list that the kind filter left empty. The caller cannot tell
 * "no city of this kind is public" from "nothing matches" by the empty list
 * alone.
 */
const KIND_FILTER_EMPTY_NOTE = 'The authorityTypes filter is on and no subject matches. No public city may be of that kind, or no city of cityIds may be of that kind: read authorityType in list_cities before you report that nothing exists.';

/**
 * "What was hot in the councils lately" — the one call a journalist or social
 * editor starts from, and the only discovery path that doesn't need
 * Elasticsearch. Ranking and visibility rules come from the landing map.
 */
export async function mcpListHotSubjects(args: {
    daysBack: number;
    cityIds?: string[];
    authorityTypes?: AuthorityType[];
    topics?: string[];
    tier?: TierScope;
    limit: number;
}) {
    const topicIds = args.topics?.length ? await resolveTopicIds(args.topics) : undefined;
    await assertCitiesInRealm(args.cityIds ?? []);
    const realm = currentRealm();

    // The kind filter is a list of city ids, as it is for search: the ranking
    // takes a city filter and knows no kind of authority.
    const { authorityTypes } = args;
    const cityIds = authorityTypes
        ? (args.cityIds?.length ? await getCityAuthoritiesInRealm(args.cityIds, realm) : await getCities({}, realm))
            .filter(city => authorityTypes.includes(city.authorityType))
            .map(city => city.id)
        : args.cityIds;
    // An empty list means "no city filter" to the ranking, which would then
    // rank every city.
    const rows = authorityTypes && cityIds?.length === 0
        ? []
        : await getHotSubjectsCached(realm, { daysBack: args.daysBack, cityIds, topicIds, tier: args.tier }, args.limit);
    const kinds = new Map(
        (await getCityAuthoritiesInRealm([...new Set(rows.map(row => row.cityId))], realm))
            .map(city => [city.id, city.authorityType]),
    );

    return {
        daysBack: args.daysBack,
        // The rows come from a cache and the kinds from the database. A row
        // whose city is gone has no kind and no page, so the list leaves it out.
        subjects: rows.flatMap(row => {
            const authorityType = kinds.get(row.cityId);
            return authorityType ? [{
                ...subjectSummary({
                    id: row.id,
                    name: row.name,
                    description: row.description,
                    cityId: row.cityId,
                    cityName: row.cityName,
                    authorityType,
                    meetingId: row.councilMeetingId,
                    meetingDate: row.meetingDate ?? null,
                    meetingName: row.meetingName ?? null,
                    administrativeBody: row.bodyName ?? null,
                    topic: row.topicName ?? null,
                }),
                discussionSeconds: row.discussionTimeSeconds ?? 0,
                speakerCount: row.speakerCount ?? 0,
            }] : [];
        }),
        ...(authorityTypes && rows.length === 0 && { note: KIND_FILTER_EMPTY_NOTE }),
    };
}

/**
 * "What's been discussed around this address" — resolve the municipality by
 * point-in-polygon, then rank its recent subjects the way the embed widget
 * does: subjects pinned within the radius first, municipality-wide (no
 * location) subjects filling remaining slots, each group ordered by the
 * standard recency/discussion blend.
 */
export async function mcpListNearbySubjects(args: {
    lat: number;
    lng: number;
    radiusMeters: number;
    tier?: TierScope;
    limit: number;
}) {
    // Listed-only lookup: we carry boundaries for far more municipalities
    // than we publish, so the permissive map helper (getCityAtPoint) would
    // resolve δήμοι we don't cover and this tool would claim coverage it
    // doesn't have.
    const city = await getListedCityAtPoint(currentRealm(), args.lng, args.lat);
    if (!city) {
        // A confident "not covered" is often just transposed arguments —
        // probe the swapped point so the answer can self-correct.
        const swapped = await getListedCityAtPoint(currentRealm(), args.lat, args.lng);
        return {
            cityId: null,
            note: swapped
                ? 'This point is not inside any municipality covered by OpenCouncil — but swapping ' +
                  `lat and lng lands in ${swapped.name}, so the coordinates may be transposed.`
                : 'This point is not inside any municipality covered by OpenCouncil.',
            subjects: [],
        };
    }

    const center: [number, number] = [args.lng, args.lat];
    const { subjects, meetingsScanned, oldestMeetingDate } = await getHotSubjectsNearPoint(
        city.id,
        center,
        args.radiusMeters,
        args.limit,
        { scope: { tier: args.tier } },
    );
    const ranked = await withDistances(subjects, center);
    const timezone = await getCityTimezone(city.id);

    return {
        cityId: city.id,
        cityName: city.name,
        radiusMeters: args.radiusMeters,
        // The window is a count of recent meetings, not a time span — these
        // bounds let a consumer report an empty list as "nothing since
        // {oldestMeetingScanned}" instead of the unbounded "nothing".
        meetingsScanned,
        oldestMeetingScanned: oldestMeetingDate != null ? isoDate(oldestMeetingDate) : null,
        subjects: ranked.map(({ subject, meeting, distanceMeters }) => ({
            ...subjectSummary({
                id: subject.id,
                name: subject.name,
                description: subject.description,
                cityId: meeting.cityId,
                cityName: city.name,
                authorityType: city.authorityType,
                meetingId: meeting.id,
                meetingDate: meeting.dateTime,
                // getListedCityAtPoint finds cities of the request's realm only.
                meetingName: meetingLabel(meeting, REALMS[currentRealm()].defaultLocale, timezone),
                administrativeBody: meeting.administrativeBody?.name ?? null,
                topic: subject.topic?.name ?? null,
            }),
            distanceMeters,
        })),
    };
}

/** The note of a search that ran on the words alone: the anonymous budget of semantic search is spent for this hour. */
const WORDS_ONLY_NOTE = 'Semantic ranking is not available right now; these results match the words of the query only.';

export async function mcpSearch(
    args: {
        query?: string;
        cityIds?: string[];
        authorityTypes?: AuthorityType[];
        personIds?: string[];
        partyIds?: string[];
        tier?: TierScope;
        administrativeBodyIds?: string[];
        administrativeBodyTypes?: AdministrativeBodyType[];
        topics?: string[];
        dateFrom?: string;
        dateTo?: string;
        page: number;
        pageSize: number;
    },
    identity: McpIdentity
) {
    // One reading of the query for the budget below and for the search: a
    // text of spaces is a listing by filters, which embeds nothing.
    const query = args.query?.trim() || undefined;
    const topicIds = args.topics?.length ? await resolveTopicIds(args.topics) : undefined;

    // searchInRealm caps the search to the realm it is given — an absent city
    // filter defaults to that realm's municipalities. The realm travels as an
    // argument because a tool handler runs outside a request scope, so the
    // Host-based resolution behind the `search()` Server Action is unavailable
    // here. The check below only turns a city id from another realm into a
    // clear error instead of an empty page.
    await assertCitiesInRealm(args.cityIds ?? []);
    if (args.administrativeBodyIds?.length) {
        await requireRealmBodies(args.administrativeBodyIds, args.cityIds);
    }

    // A semantic search embeds its query with a hosted model. A caller with
    // a token is a known account. A caller without one shares a budget with
    // every other: past it, the search still answers, on the words alone,
    // and the note says so, because the ranking is then weaker.
    const semantic = !query || identity !== null || (await claimSharedBudget('mcp-anonymous-semantic')).ok;

    const response = await searchInRealm({
        query,
        cityIds: args.cityIds,
        authorityTypes: args.authorityTypes,
        personIds: args.personIds,
        partyIds: args.partyIds,
        tier: args.tier,
        administrativeBodyIds: args.administrativeBodyIds,
        administrativeBodyTypes: args.administrativeBodyTypes,
        topicIds,
        dateRange: openDateRange(args.dateFrom, args.dateTo, isoDate(new Date())),
        config: {
            size: args.pageSize,
            from: (args.page - 1) * args.pageSize,
            enableSemanticSearch: semantic,
            detailed: false,
            // This tool takes its filters as arguments, and the tool description
            // tells the caller to resolve names to ids first, so there is nothing
            // for a model to read out of the free text that the caller could not
            // state. Deriving it anyway narrows a page invisibly — and, because
            // each page derives independently and the model is not deterministic,
            // two pages of one query can be computed over different city sets.
            extractFilters: false,
        },
    }, currentRealm(), { origin: { surface: 'mcp', automated: false } });

    // Stale-index hits (unreleased/deleted after indexing) are dropped inside
    // search() at the DB-hydration boundary, which also alerts admins. When
    // anything was dropped, the total may still count hidden hits on other
    // pages — omit it rather than report a number that leaks their existence.
    const notes = [
        ...(response.dropped === 0 ? [] : ['Some results on this page were unavailable; the total count is unknown.']),
        ...(semantic ? [] : [WORDS_ONLY_NOTE]),
        ...(args.authorityTypes && response.total === 0 ? [KIND_FILTER_EMPTY_NOTE] : []),
    ];
    return {
        results: response.results.map(result => ({
            ...subjectSummary({
                id: result.id,
                name: result.name,
                description: result.description,
                cityId: result.cityId,
                cityName: result.councilMeeting.city.name,
                authorityType: result.councilMeeting.city.authorityType,
                meetingId: result.councilMeetingId,
                meetingDate: result.councilMeeting.dateTime,
                meetingName: meetingLabelInCity(result.councilMeeting, REALMS[result.councilMeeting.city.realm].defaultLocale),
                administrativeBody: result.councilMeeting.administrativeBody?.name ?? null,
                topic: result.topic?.name ?? null,
            }),
            score: result.score,
        })),
        pagination: response.dropped === 0
            ? paginationOf(response.total, args.page, args.pageSize)
            : { page: args.page, pageSize: args.pageSize },
        ...(notes.length > 0 && { note: notes.join(' ') }),
    };
}

/**
 * The municipalities whose non-public content this identity may reach —
 * everything for a superadmin, the administered ones for everyone else,
 * none for anonymous callers. The highlight listing reads it.
 * `search` does not: it returns released subjects only, for every identity.
 */
async function editableCities(identity: McpIdentity): Promise<UserCityRights> {
    if (!identity) return emptyReach();
    return getUserCityRights(identity.userId, 'highlight.manage');
}

// --- Fetch (OpenAI deep-research compatible) ------------------------------

export async function mcpFetch(id: string, identity: McpIdentity) {
    if (id.startsWith('city:')) {
        const city = await mcpGetCity(id.slice('city:'.length), identity);
        return {
            id,
            title: city.name,
            text: JSON.stringify(city, null, 2),
            url: city.url,
            metadata: { type: 'city' },
        };
    }

    if (id.startsWith('person:')) {
        const person = await mcpGetPerson(id.slice('person:'.length));
        return {
            id,
            title: person.name,
            text: JSON.stringify(person, null, 2),
            url: person.url,
            metadata: { type: 'person' },
        };
    }

    if (id.startsWith('party:')) {
        const party = await mcpGetParty(id.slice('party:'.length));
        return {
            id,
            title: party.name,
            text: JSON.stringify(party, null, 2),
            url: party.url,
            metadata: { type: 'party' },
        };
    }

    if (id.startsWith('meeting:')) {
        const [cityId, meetingId] = id.slice('meeting:'.length).split('/');
        if (!cityId || !meetingId) {
            throw new BadRequestError('Meeting ids look like "meeting:{cityId}/{meetingId}"');
        }
        const meeting = await mcpGetMeeting(cityId, meetingId, identity);
        return {
            id,
            title: meeting.name,
            text: JSON.stringify(meeting, null, 2),
            url: meeting.url,
            metadata: { type: 'meeting' },
        };
    }

    const subject = await mcpGetSubject(id.replace(/^subject:/, ''), identity);
    const text = [
        subject.description,
        ...subject.contributions.map(contribution => `${contribution.speaker}: ${contribution.text}`),
    ].join('\n\n');
    return {
        id,
        title: subject.name,
        text,
        url: subject.url,
        metadata: {
            type: 'subject',
            cityId: subject.cityId,
            meetingId: subject.meetingId,
            topic: subject.topic,
        },
    };
}

// --- Highlights -----------------------------------------------------------

const RENDER_STARTED_MESSAGE =
    'Video generation started — it takes a few minutes. Poll get_highlight for the result; '
    + 'the creator is also emailed when it finishes.';

type CreatedHighlightVideo =
    | { status: 'not_generated' }
    | { status: 'generating'; format: HighlightRenderOptions };

export async function mcpCreateHighlight(
    identity: McpIdentity,
    args: {
        cityId: string;
        meetingId: string;
        name: string;
        utteranceIds: string[];
        subjectId?: string;
        /** Render the clip in the same call, instead of a second round trip. */
        video?: Partial<HighlightRenderOptions>;
    }
) {
    if (!identity) {
        throw new UnauthorizedError(authHint());
    }

    // Same visibility as the read tools: released, or a draft the identity
    // may see (city editors).
    const meeting = await requireVisibleMeeting(args.cityId, args.meetingId, identity);

    // Agents assemble utterance ids by hand, so a wrong one is routine. Say
    // which ids are wrong instead of letting the insert fail opaquely.
    const found = await prisma.utterance.findMany({
        where: { id: { in: args.utteranceIds } },
        select: { id: true, speakerSegment: { select: { cityId: true, meetingId: true } } },
    });
    const foundIds = new Set(found.map(utterance => utterance.id));
    const unknown = args.utteranceIds.filter(id => !foundIds.has(id));
    if (unknown.length > 0) {
        throw new BadRequestError(
            `Unknown utterance id(s): ${unknown.join(', ')}. Utterance ids come from get_subject_transcript, or get_transcript with includeUtteranceIds.`
        );
    }
    const foreign = found.filter(
        utterance =>
            utterance.speakerSegment.cityId !== args.cityId ||
            utterance.speakerSegment.meetingId !== args.meetingId
    );
    if (foreign.length > 0) {
        throw new BadRequestError(
            `Utterance(s) ${foreign.map(u => u.id).join(', ')} belong to a different meeting — a highlight can only span one meeting.`
        );
    }

    // Deliberately no `id`: the MCP surface only ever creates highlights, so
    // this always takes upsertHighlightCore's create branch — the update
    // branch (which deletes the previous utterance selection) is unreachable
    // from here. The write-tool annotations in server.ts lean on exactly
    // this: `destructiveHint: false` on create_highlight AND on
    // generate_highlight_video (a re-render can only reformat content that
    // cannot change). Adding a highlightId parameter would falsify both.
    // The `video` argument below does not: it queues a render of this new
    // highlight, which destroys nothing. It does mean a retried call costs a
    // second render, so the render failure path returns the id rather than
    // throwing — see the catch below.
    const highlight = await upsertHighlightCore(identity.userId, {
        name: args.name,
        meetingId: args.meetingId,
        cityId: args.cityId,
        utteranceIds: args.utteranceIds,
        subjectId: args.subjectId,
    });

    const created = {
        id: highlight.id,
        name: highlight.name,
        cityId: args.cityId,
        meetingId: args.meetingId,
        utteranceCount: highlight.highlightedUtterances.length,
        url: urls.highlights(args.cityId, args.meetingId),
    };

    // One return, so callers read `video` and `next` off one shape rather than
    // narrowing a union of branches.
    let video: CreatedHighlightVideo = { status: 'not_generated' };
    let next: string;

    if (!args.video) {
        next = 'The selection is saved without a video. Render one with generate_highlight_video only if the user asks for a clip.';
    } else if (!meeting.videoUrl) {
        // The highlight is already saved, so everything below reports back
        // instead of throwing: an error here would lose a selection the user
        // has approved, over a video they can still do without.
        next = 'The highlight is saved, but this meeting has no video, so no clip can be rendered from it.';
    } else {
        const requested = resolveRenderOptions(args.video);
        try {
            await requestGenerateHighlightCore(highlight.id, toGenerateOptions(requested));
            video = { status: 'generating', format: requested };
            next = RENDER_STARTED_MESSAGE;
        } catch (error) {
            // The render runs on a separate service, so it fails for reasons
            // the highlight does not share. Name the id the caller retries
            // with: a bare error would read as "nothing was saved" and earn a
            // second create_highlight, and a second highlight.
            console.error('MCP highlight render request failed:', error);
            next = 'The highlight is saved, but the video render could not be started. '
                + 'Retry it with generate_highlight_video and this highlight id.';
        }
    }

    return { ...created, video, next };
}

export async function mcpListHighlights(
    identity: McpIdentity,
    args: { cityId?: string; meetingId?: string; limit: number }
) {
    if (!identity) throw new UnauthorizedError(authHint());
    if (args.cityId) await requireRealmCity(args.cityId);

    // Editors see their cities' highlights, everyone else only their own —
    // the same rule canViewHighlight applies on the site.
    const scope = await editableCities(identity);
    const ownership: Prisma.HighlightWhereInput[] = [
        { createdById: identity.userId },
        ...(scope.realms.size > 0 ? [{ meeting: { city: { realm: { in: [...scope.realms] } } } }] : []),
        ...(scope.cityIds.size > 0 ? [{ cityId: { in: [...scope.cityIds] } }] : []),
        ...(scope.bodies.size > 0 ? [{ meeting: { administrativeBodyId: { in: [...scope.bodies.keys()] } } }] : []),
    ];

    // A named city passed the realm guard; without one the list is the realm's.
    const where: Prisma.HighlightWhereInput = {
        ...(args.cityId ? { cityId: args.cityId } : { meeting: { city: { realm: currentRealm() } } }),
        ...(args.meetingId && { meetingId: args.meetingId }),
        ...(scope.all ? {} : { OR: ownership }),
    };

    const highlights = await prisma.highlight.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        take: args.limit,
        select: {
            id: true,
            name: true,
            cityId: true,
            meetingId: true,
            subjectId: true,
            videoUrl: true,
            muxPlaybackId: true,
            isShowcased: true,
            updatedAt: true,
            _count: { select: { highlightedUtterances: true } },
        },
    });

    return {
        highlights: highlights.map(highlight => ({
            id: highlight.id,
            name: highlight.name,
            cityId: highlight.cityId,
            meetingId: highlight.meetingId,
            subjectId: highlight.subjectId,
            utteranceCount: highlight._count.highlightedUtterances,
            hasVideo: Boolean(highlight.videoUrl),
            showcased: highlight.isShowcased,
            updatedAt: highlight.updatedAt.toISOString(),
            url: urls.highlights(highlight.cityId, highlight.meetingId),
        })),
    };
}

/**
 * Showcasing publishes a clip on the municipality's pages, so it takes
 * city-editor rights rather than mere ownership — matching the website.
 */
export async function mcpSetHighlightShowcase(identity: McpIdentity, highlightId: string, showcased: boolean) {
    if (!identity) throw new UnauthorizedError(authHint());

    const highlight = await prisma.highlight.findUnique({
        where: { id: highlightId },
        select: { cityId: true, meetingId: true, name: true, muxPlaybackId: true },
    });
    if (!highlight) throw new NotFoundError('Highlight not found');
    await requireRealmCity(highlight.cityId);

    const canEdit = await canUserEditCity(identity.userId, highlight.cityId, 'highlight.manage');
    if (!canEdit) {
        throw new ForbiddenError('Only city administrators can showcase highlights');
    }
    if (showcased && !highlight.muxPlaybackId) {
        throw new BadRequestError(
            'This highlight has no rendered video yet — run generate_highlight_video and wait for it to be ready.'
        );
    }

    await prisma.highlight.update({ where: { id: highlightId }, data: { isShowcased: showcased } });

    return {
        id: highlightId,
        name: highlight.name,
        showcased,
        url: urls.highlights(highlight.cityId, highlight.meetingId),
    };
}

async function requireManagedHighlight(identity: McpIdentity, highlightId: string) {
    if (!identity) {
        throw new UnauthorizedError(authHint());
    }

    const highlight = await prisma.highlight.findUnique({
        where: { id: highlightId },
        include: {
            _count: { select: { highlightedUtterances: true } },
            meeting: { select: { videoUrl: true } },
        },
    });
    if (!highlight) throw new NotFoundError('Highlight not found');

    if (!(await canActorManageHighlight(identity.userId, highlight))) {
        throw new NotFoundError('Highlight not found');
    }
    // Realm-scoped like every by-id tool; it also records the city's realm for
    // the highlight's links.
    await requireRealmCity(highlight.cityId).catch(() => {
        throw new NotFoundError('Highlight not found');
    });

    return highlight;
}

/**
 * The video-render pipeline is asynchronous: a generateHighlight TaskStatus is
 * queued for the backend, and on success the callback writes videoUrl /
 * muxPlaybackId onto the highlight (see handleGenerateHighlightResult). Tasks
 * are matched to a highlight through requestBody.parts[0].id, same as
 * getGenerateHighlightTasksForHighlight in src/lib/db/tasks.ts.
 */
/** Every generateHighlight task for this highlight, newest first. */
async function generationTasksFor(highlight: { id: string; cityId: string; meetingId: string }) {
    const tasks = await prisma.taskStatus.findMany({
        where: {
            type: 'generateHighlight',
            cityId: highlight.cityId,
            councilMeetingId: highlight.meetingId,
        },
        orderBy: { createdAt: 'desc' },
        select: { status: true, stage: true, percentComplete: true, requestBody: true },
    });

    return tasks.filter(task => {
        try {
            const body = JSON.parse(task.requestBody) as { parts?: Array<{ id?: string }> };
            return body.parts?.[0]?.id === highlight.id;
        } catch {
            return false;
        }
    });
}

type HighlightVideoStatus =
    | { status: 'ready'; videoUrl: string; streamUrl?: string; format?: HighlightRenderOptions }
    | {
        status: 'generating';
        stage?: string;
        percentComplete?: number;
        format?: HighlightRenderOptions;
        /** The old clip, still playable until the new one replaces it. */
        replacingVideoUrl?: string;
    }
    | { status: 'failed' }
    | { status: 'not_generated' };

async function highlightVideoStatus(highlight: {
    id: string;
    cityId: string;
    meetingId: string;
    videoUrl: string | null;
    muxPlaybackId: string | null;
}): Promise<HighlightVideoStatus> {
    const tasks = await generationTasksFor(highlight);

    // Check for a running render first: during a re-render the highlight still
    // holds the previous clip, and reporting that as "ready" would hand callers
    // the old format while the one they asked for is still rendering.
    const inFlight = tasks.find(task => task.status !== 'failed' && task.status !== 'succeeded');
    if (inFlight) {
        const format = renderOptionsFromRequestBody(inFlight.requestBody);
        return {
            status: 'generating',
            ...(inFlight.stage && { stage: inFlight.stage }),
            ...(inFlight.percentComplete != null && { percentComplete: inFlight.percentComplete }),
            ...(format && { format }),
            ...(highlight.videoUrl && { replacingVideoUrl: highlight.videoUrl }),
        };
    }

    if (highlight.videoUrl) {
        // Report the settings the existing clip was rendered with, so callers
        // can tell whether it needs re-rendering in another format.
        const succeeded = tasks.find(task => task.status === 'succeeded');
        const format = succeeded ? renderOptionsFromRequestBody(succeeded.requestBody) : null;
        return {
            status: 'ready',
            videoUrl: highlight.videoUrl,
            ...(highlight.muxPlaybackId && { streamUrl: `https://stream.mux.com/${highlight.muxPlaybackId}.m3u8` }),
            ...(format && { format }),
        };
    }

    const task = tasks[0];
    if (!task) return { status: 'not_generated' };
    if (task.status === 'failed') return { status: 'failed' };
    // Succeeded, but no videoUrl yet: the task is marked succeeded before the
    // callback writes the url, so this is the gap between the two. Calling it
    // failed here would stop an agent polling seconds before the clip lands.
    return { status: 'generating' };
}

export async function mcpGetHighlight(identity: McpIdentity, highlightId: string) {
    const highlight = await requireManagedHighlight(identity, highlightId);
    const video = await highlightVideoStatus(highlight);

    return {
        id: highlight.id,
        name: highlight.name,
        cityId: highlight.cityId,
        meetingId: highlight.meetingId,
        subjectId: highlight.subjectId,
        utteranceCount: highlight._count.highlightedUtterances,
        video,
        ...(video.status === 'generating' && {
            note: 'Video generation takes a few minutes. Poll get_highlight again later; the creator is also emailed when it finishes.',
        }),
        url: urls.highlights(highlight.cityId, highlight.meetingId),
    };
}

export async function mcpGenerateHighlightVideo(
    identity: McpIdentity,
    highlightId: string,
    options?: Partial<HighlightRenderOptions>
) {
    const highlight = await requireManagedHighlight(identity, highlightId);
    const requested = resolveRenderOptions(options);
    const tasks = await generationTasksFor(highlight);

    // A second concurrent render would race the first to write videoUrl on the
    // same highlight, so let the one in flight finish.
    const inFlight = tasks.find(task => task.status !== 'failed' && task.status !== 'succeeded');
    if (inFlight) {
        return mcpGetHighlight(identity, highlightId);
    }

    // Re-render only when the existing clip is in a different format.
    if (highlight.videoUrl) {
        const succeeded = tasks.find(task => task.status === 'succeeded');
        const current = succeeded ? renderOptionsFromRequestBody(succeeded.requestBody) : null;
        if (current && sameRenderOptions(current, requested)) {
            return mcpGetHighlight(identity, highlightId);
        }
    }

    if (!highlight.meeting.videoUrl) {
        throw new BadRequestError('This meeting has no video, so a highlight video cannot be rendered.');
    }

    await requestGenerateHighlightCore(highlightId, toGenerateOptions(requested));

    return {
        id: highlight.id,
        name: highlight.name,
        video: { status: 'generating' as const, format: requested },
        note: RENDER_STARTED_MESSAGE,
    };
}
