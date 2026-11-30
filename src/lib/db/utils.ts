// Not "use server": every export here is called only from server-side task
// orchestration (processAgenda, summarize), never from a client component.
// Marking the module server-only keeps these functions — including the
// bulk-writing saveSubjectsForMeeting — off the public Server Action surface.
import "server-only";

import { getTranscript } from "./transcript";
import { getPeopleWhoMaySpeak } from "./people";
import { getPartiesForCity } from "./parties";
import { getTopics } from "./topics";
import { getCity } from "./cities";
import { getCouncilMeetingDirect } from "./meetings";
import { FixFromMinutesRequest, FixTranscriptRequest, RequestOnTranscript, RosterPerson, SummarizeRequest, SummarizeResult, TranscribeRequest, Subject } from "../apiTypes";
import { localCalendarDate } from "@/lib/formatters/time";
import { buildSpeakerRoster, describeRolesAt } from "@/lib/tasks/speakerRoster";
import prisma from "./prisma";
import { getSubjectsForMeeting, extractUtteranceIdsFromContributions } from "./subject";
import { DiscussionStatus, Subject as DbSubject, type Realm, type Topic } from "@prisma/client";
import { getPartyFromRoles } from "../utils";
import { roleWithRelationsInclude } from "./types";
import { agendaDescriptionsByRowId, categorizeSubjectsForUpsert, heldByOfficeSelect, isHeldByOffice, matchHeldNonAgendaSubjects, outOfAgendaListClosed } from "./subject-helpers";
import { getLatestProcessAgendaSubjects } from "./tasksInternal";
import { getRealmCountry } from "@/lib/realm";
import { getCityRealm } from "./cityRealm";
import { bucketKeyOf, presignGet } from "@/lib/s3";
import { isMeetingUpload } from "@/lib/uploads";
import { getRoleTitles } from "@/i18n/roleTitles";
import { rederiveMeetingQuietly } from "@/lib/derivation/rederive";
import { withDocument } from "@/lib/decisions/document";

/**
 * How long the task server can read the minutes. The URL is signed when the
 * task is requested, and a queue on the task server can delay the start.
 */
const MINUTES_READ_SECONDS = 24 * 60 * 60;

// discussionStatus arrives from the external task server, so it is validated before it
// reaches Prisma. An unknown value is a PrismaClientValidationError, which would abort the
// whole subject transaction. src/lib/db/speakerSegments.ts validates the same field on the
// editor path, where an invalid value is a caller error and throws.
const VALID_DISCUSSION_STATUSES = new Set<string>(Object.values(DiscussionStatus));

// Type for the Prisma interactive transaction client
type PrismaTxClient = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

export async function getRequestOnTranscriptRequestBody(
    councilMeetingId: string,
    cityId: string,
    { keepSpeakerTagsApart = false }: { keepSpeakerTagsApart?: boolean } = {}
): Promise<Omit<RequestOnTranscript, 'callbackUrl'>> {
    const transcript = await getTranscript(councilMeetingId, cityId, {
        joinAdjacentSameSpeakerSegments: true,
        joinSameSpeakerTagOnly: keepSpeakerTagsApart,
    });
    // Ungated: the task-server callback carries no session (see getCouncilMeetingDirect).
    const councilMeeting = await getCouncilMeetingDirect(cityId, councilMeetingId);

    if (!councilMeeting) {
        throw new Error('Council meeting not found');
    }

    // People identified in the transcript (for speaker lookup).
    // Uses direct DB query so speakers assigned outside the meeting's
    // administrative body filter are still resolved correctly.
    const transcriptPersonIds = [...new Set(
        transcript.map(s => s.speakerTag.personId).filter((id): id is string => id != null)
    )];
    const identifiedPeople = transcriptPersonIds.length > 0
        ? await prisma.person.findMany({
            where: { id: { in: transcriptPersonIds } },
            include: { roles: roleWithRelationsInclude }
        })
        : [];

    // The people who may speak at this meeting (for LLM context)
    const meetingPeople = await getPeopleWhoMaySpeak(cityId, councilMeeting.administrativeBodyId, councilMeeting.dateTime);
    const parties = await getPartiesForCity(cityId);
    const city = await getCity(cityId);

    if (!city) {
        throw new Error('City not found');
    }
    const roleTitles = await getRoleTitles(city);

    // Realm-scoped taxonomy — use the city's realm, not a global topic set.
    const topics = await getTopics(city.realm);

    return {
        transcript: transcript.map(segment => {
            const speakerTag = segment.speakerTag;
            const person = identifiedPeople.find(p => p.id === speakerTag.personId);
            const party = person ? getPartyFromRoles(person.roles, councilMeeting.dateTime) : null;

            return {
                speakerName: person?.name || speakerTag.label,
                speakerParty: party?.name || null,
                speakerRole: person ? describeRolesAt(person.roles, councilMeeting.dateTime, councilMeeting.administrativeBodyId, roleTitles) : null,
                speakerSegmentId: segment.id,
                speakerTagId: segment.speakerTagId,
                speakerId: person?.id || null,
                text: segment.utterances.map(u => u.text).join(' '),
                utterances: segment.utterances.map(u => ({
                    text: u.text,
                    utteranceId: u.id,
                    startTimestamp: u.startTimestamp,
                    endTimestamp: u.endTimestamp
                }))
            };
        }),
        topicLabels: topics.map(t => ({ name: t.name, description: t.description })),
        cityName: city.name,
        authorityType: city.authorityType,
        cityLanguage: city.language,
        // Scopes geocoding of subject locations to the right country.
        country: getRealmCountry(city.realm),
        administrativeBodyName: councilMeeting.administrativeBody?.name || null,
        people: buildSpeakerRoster(meetingPeople, councilMeeting.dateTime, councilMeeting.administrativeBodyId, roleTitles),
        // For a task server that predates `people`: the same people by party.
        partiesWithPeople: parties.map(p => ({
            name: p.name,
            people: meetingPeople.filter(person => {
                const party = getPartyFromRoles(person.roles, councilMeeting.dateTime);
                return party?.id === p.id;
            }).map((person) => {
                return {
                    name: person.name,
                    role: describeRolesAt(person.roles, councilMeeting.dateTime, councilMeeting.administrativeBodyId, roleTitles) ?? ''
                }
            })
        })),
        date: councilMeeting.dateTime.toISOString().split('T')[0]
    };
}

/**
 * The fixTranscript request. With the meeting's people and a speaker tag id on
 * every segment, the task returns speaker hints alongside the text corrections.
 */
export async function getFixTranscriptRequestBody(councilMeetingId: string, cityId: string): Promise<Omit<FixTranscriptRequest, 'callbackUrl'>> {
    // Speaker hints judge each diarization speaker on its own, so two tags the
    // voiceprint matched to one person must not reach the task as one speaker.
    return getRequestOnTranscriptRequestBody(councilMeetingId, cityId, { keepSpeakerTagsApart: true });
}

/**
 * The fixFromMinutes request: the transcript as fixTranscript left it, the
 * municipality's minutes, and what picks the meeting inside a document that
 * holds several. The caller checks that the meeting has the minutes.
 */
export async function getFixFromMinutesRequestBody(councilMeetingId: string, cityId: string): Promise<Omit<FixFromMinutesRequest, 'callbackUrl'>> {
    const [base, meeting, city] = await Promise.all([
        getRequestOnTranscriptRequestBody(councilMeetingId, cityId, { keepSpeakerTagsApart: true }),
        getCouncilMeetingDirect(cityId, councilMeetingId),
        getCity(cityId),
    ]);
    if (!meeting?.municipalMinutesUrl) {
        throw new Error('The meeting has no municipal minutes');
    }
    if (!city) {
        throw new Error('City not found');
    }
    return {
        ...base,
        municipalMinutesUrl: await minutesUrlForTask(meeting.municipalMinutesUrl, meeting),
        meetingDate: localCalendarDate(meeting.dateTime, city.timezone),
        sessionNumber: meeting.sessionNumber,
    };
}

/**
 * The minutes URL that the task server reads. Uploaded minutes are private,
 * so a file in our bucket gets a signed URL. The editors of the meeting can
 * read the request of its task, so only the minutes uploaded for this meeting
 * are signed: knowing the URL of another meeting's file grants no read.
 */
async function minutesUrlForTask(
    url: string, meeting: { cityId: string; id: string },
): Promise<string> {
    const key = bucketKeyOf(url);
    if (key === null) return url;
    if (!isMeetingUpload(key, meeting, 'municipalMinutes')) {
        throw new Error('The minutes file was not uploaded for this meeting. Upload it again for this meeting.');
    }
    return presignGet(key, MINUTES_READ_SECONDS);
}

let getAgendaItemIndex = (subject: Pick<DbSubject, 'agendaItemIndex' | 'nonAgendaReason'>): number | "BEFORE_AGENDA" | "OUT_OF_AGENDA" | null => {
    if (subject.agendaItemIndex) return subject.agendaItemIndex;

    if (!subject.nonAgendaReason) {
        return null;
    }

    return subject.nonAgendaReason === "beforeAgenda" ? "BEFORE_AGENDA" : "OUT_OF_AGENDA";
}

export async function getSummarizeRequestBody(councilMeetingId: string, cityId: string, requestedSubjects: string[], additionalInstructions?: string, { force = false }: { force?: boolean } = {}): Promise<Omit<SummarizeRequest, 'callbackUrl'>> {
    const baseRequest = await getRequestOnTranscriptRequestBody(councilMeetingId, cityId);
    const [existingSubjects, holdRows, meeting] = await Promise.all([
        getSubjectsForMeeting(cityId, councilMeetingId),
        // Read apart: the pages share getSubjectsForMeeting, and do not need the attendance changes.
        prisma.subject.findMany({ where: { cityId, councilMeetingId }, select: { id: true, ...heldByOfficeSelect } }),
        prisma.councilMeeting.findUnique({ where: { cityId_id: { cityId, id: councilMeetingId } }, select: { noOutOfAgendaItems: true } }),
    ]);
    const heldIds = new Set(holdRows.filter(isHeldByOffice).map(s => s.id));
    // A summarize that already succeeded runs again only with force, and its rows then hold the previous summary.
    // Without force, the rows still hold the text that processAgenda wrote.
    const agendaDescriptions = force
        ? agendaDescriptionsByRowId(await getLatestProcessAgendaSubjects(cityId, councilMeetingId), existingSubjects)
        : new Map<string, string>();
    return {
        ...baseRequest,
        requestedSubjects,
        // The office entered the out-of-agenda items, or marked that there are
        // none (issue 1029): summarize assigns to them and creates no other.
        ...(outOfAgendaListClosed(existingSubjects, meeting?.noOutOfAgendaItems ?? false) ? { outOfAgendaComplete: true } : {}),
        existingSubjects: existingSubjects
            // When force re-running, only send agenda subjects — non-agenda subjects
            // (BEFORE_AGENDA/OUT_OF_AGENDA) will be rediscovered fresh by the backend.
            // A subject the office holds is sent always, with its id, so the
            // result updates it instead of adding another.
            .filter(s => force ? (s.agendaItemIndex || heldIds.has(s.id)) : (s.agendaItemIndex || s.nonAgendaReason))
            .map(s => ({
            // The row's own id, so the result names the row it updates (issue 366).
            id: s.id,
            name: s.name,
            description: agendaDescriptions.get(s.id) ?? s.description,
            introducedByPersonId: s.introducedBy?.id || null,
            topicLabel: s.topic?.name || null,
            location: s.location && s.location.coordinates ? {
                type: s.location.type,
                text: s.location.text,
                coordinates: [[s.location.coordinates.x, s.location.coordinates.y]]
            } : null,
            agendaItemIndex: getAgendaItemIndex(s)!,
            context: s.context ? {
                text: s.context,
                citationUrls: s.contextCitationUrls
            } : null,
            // NEW: Include contributions (preferred) or fallback to empty array
            speakerContributions: s.contributions.length > 0
                ? s.contributions.map(c => ({
                    speakerId: c.speakerId,
                    speakerName: c.speakerName ?? c.speaker?.name ?? null,
                    text: c.text
                }))
                : [], // Backend will handle empty contributions
            // NEW: Include importance fields if they exist
            topicImportance: (s.topicImportance as any) || 'normal',
            proximityImportance: (s.proximityImportance as any) || 'none'
        })),
        additionalInstructions
    };
}

export async function getAvailableSpeakerSegmentIds(councilMeetingId: string, cityId: string): Promise<string[]> {
    const speakerSegments = await prisma.speakerSegment.findMany({
        select: {
            id: true
        },
        where: {
            meetingId: councilMeetingId,
            cityId
        }
    });
    return speakerSegments.map(s => s.id);
}

/**
 * The active topics of a realm by name. processAgenda and summarize offer the
 * model the topics of the city's realm and resolve its labels here. Topics are
 * per realm: another realm can have a topic of the same name.
 */
export async function getTopicsByName(realm: Realm): Promise<Map<string, Topic>> {
    return new Map((await getTopics(realm)).map(topic => [topic.name, topic]));
}

// --- Internal helpers for saveSubjectsForMeeting ---

async function validateSubjectPersons(subjects: Subject[], cityId: string) {
    const realm = await getCityRealm(cityId);
    if (!realm) {
        throw new Error(`City not found: ${cityId}`);
    }
    const topicsByName = await getTopicsByName(realm);

    const speakerIds = subjects
        .flatMap(s => s.speakerContributions.map(c => c.speakerId))
        .filter(Boolean) as string[];

    const existingPersons = speakerIds.length > 0
        ? await prisma.person.findMany({
            where: { id: { in: speakerIds }, cityId },
            select: { id: true }
        })
        : [];

    const validSpeakerIds = new Set(existingPersons.map(p => p.id));

    const personIdsToCheck = subjects
        .map(s => s.introducedByPersonId)
        .filter(Boolean) as string[];

    const existingIntroducers = personIdsToCheck.length > 0
        ? await prisma.person.findMany({
            where: { id: { in: personIdsToCheck }, cityId },
            select: { id: true }
        })
        : [];

    const existingIntroducerIds = new Set(existingIntroducers.map(p => p.id));

    return { topicsByName, validSpeakerIds, existingIntroducerIds };
}

async function createLocationInTx(
    tx: PrismaTxClient,
    location: NonNullable<Subject['location']>
): Promise<string> {
    const cuid = await tx.$queryRaw<[{ cuid: string }]>`
        SELECT gen_random_uuid()::text as cuid
    `;
    const result = await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO "Location" (id, type, text, coordinates)
        VALUES (
            ${cuid[0].cuid}::text,
            ${location.type}::"LocationType",
            ${location.text}::text,
            ST_GeomFromGeoJSON(${JSON.stringify({
                type: location.type === 'point' ? 'Point' :
                      location.type === 'lineString' ? 'LineString' : 'Polygon',
                coordinates: location.coordinates[0]
            })})
        )
        RETURNING id
    `;
    return result[0].id;
}

async function createHighlightInTx(
    tx: PrismaTxClient,
    params: {
        subjectId: string;
        subjectName: string;
        cityId: string;
        councilMeetingId: string;
        speakerContributions: { text: string }[];
    }
): Promise<void> {
    const utteranceIds = extractUtteranceIdsFromContributions(params.speakerContributions);
    if (utteranceIds.length > 0) {
        const highlight = await tx.highlight.create({
            data: {
                name: params.subjectName,
                meeting: {
                    connect: { cityId_id: { cityId: params.cityId, id: params.councilMeetingId } }
                },
                subject: { connect: { id: params.subjectId } }
            }
        });

        await tx.highlightedUtterance.createMany({
            data: utteranceIds.map(utteranceId => ({
                utteranceId,
                highlightId: highlight.id
            }))
        });
    }
}

async function linkDiscussedInReferences(
    subjects: Subject[],
    subjectIdMap: Map<string, string>
): Promise<void> {
    const subjectsWithDiscussedIn = subjects.filter(s => s.discussedIn);
    if (subjectsWithDiscussedIn.length > 0) {
        for (const subject of subjectsWithDiscussedIn) {
            const apiIdentifier = subject.id || subject.name;
            const subjectDbId = subjectIdMap.get(apiIdentifier);
            const primarySubjectDbId = subjectIdMap.get(subject.discussedIn!);

            if (subjectDbId && primarySubjectDbId) {
                await prisma.subject.update({
                    where: { id: subjectDbId },
                    data: {
                        discussedIn: { connect: { id: primarySubjectDbId } }
                    }
                });
            } else {
                console.warn(`Could not link subject "${subject.name}" to primary subject "${subject.discussedIn}"`);
            }
        }
    }
}

// --- Exported functions ---

/**
 * Applies the summarize task's utterance discussion tags inside the caller's transaction.
 *
 * These tags must commit together with the subjects they point at. PGSync re-indexes a subject
 * only when the Subject row itself changes, so tags written after the subject transaction
 * commits never reach the search index and the discussion metrics stay at their pre-tagging
 * values. See "Deploying a Schema Change" in elasticsearch/README.md.
 *
 * Rows are grouped by (subject, status) so one meeting costs tens of statements rather than
 * thousands. An id that no longer exists simply matches nothing, so a regenerated transcript
 * needs no separate existence check.
 *
 * @param tx            the caller's transaction client
 * @param statuses      utterance discussion statuses from the summarize response
 * @param subjectIdMap  API subject identifier -> database subject id
 * @returns the number of utterances actually tagged
 */
async function applyUtteranceDiscussionStatusesInTx(
    tx: PrismaTxClient,
    statuses: NonNullable<SummarizeResult['utteranceDiscussionStatuses']>,
    subjectIdMap: Map<string, string>
): Promise<number> {
    // Keep the last entry per utterance; the response can repeat one. Entries carrying a
    // status outside the enum are dropped here rather than allowed to abort the transaction.
    const deduped = new Map<string, NonNullable<SummarizeResult['utteranceDiscussionStatuses']>[number]>();
    let unknownStatuses = 0;
    for (const status of statuses) {
        if (!VALID_DISCUSSION_STATUSES.has(status.status)) {
            console.warn(`Unknown discussionStatus "${status.status}" for utterance ${status.utteranceId} - skipping`);
            unknownStatuses++;
            continue;
        }
        if (deduped.has(status.utteranceId)) {
            console.warn(`Duplicate utterance ID in response: ${status.utteranceId} - keeping last entry`);
        }
        deduped.set(status.utteranceId, status);
    }

    // Group by the pair actually written, so each group is a single updateMany.
    const groups = new Map<string, { subjectId: string | null; status: DiscussionStatus; utteranceIds: string[] }>();
    for (const entry of deduped.values()) {
        const subjectDbId = entry.subjectId ? subjectIdMap.get(entry.subjectId) ?? null : null;
        if (entry.subjectId && !subjectDbId) {
            console.warn(`Could not find database subject for API subject ID: ${entry.subjectId}`);
        }
        const key = `${entry.status}::${subjectDbId ?? ''}`;
        const group = groups.get(key) ?? { subjectId: subjectDbId, status: entry.status, utteranceIds: [] };
        group.utteranceIds.push(entry.utteranceId);
        groups.set(key, group);
    }

    let tagged = 0;
    for (const group of groups.values()) {
        const { count } = await tx.utterance.updateMany({
            where: { id: { in: group.utteranceIds } },
            data: { discussionStatus: group.status, discussionSubjectId: group.subjectId }
        });
        tagged += count;
    }

    console.log(
        `Saved ${tagged} utterance discussion statuses in ${groups.size} statements ` +
        `(${deduped.size - tagged} ids no longer exist, ${unknownStatuses} unknown statuses)`
    );
    return tagged;
}

/**
 * Save subjects for a meeting using upsert semantics: matches incoming subjects
 * to existing ones by name first and numeric agendaItemIndex second, then
 * updates in-place (preserving
 * database IDs). Subjects with BEFORE_AGENDA/OUT_OF_AGENDA are always replaced
 * (old non-agenda subjects deleted, new ones created). Unmatched existing
 * subjects with numeric agendaItemIndex are left untouched — their data and
 * highlights are preserved.
 *
 * When no existing subjects are present (first run), this behaves as a pure
 * create. This preserves subject IDs that are indexed in Elasticsearch (via
 * PGSync), preventing orphaned records on re-summarize.
 *
 * After the commit it derives the meeting again, because the attendance and the
 * votes follow the subjects and their order. A failure there does not throw. It
 * does not derive when it deleted a subject with a linked document: the
 * derivation would lose the facts that only that document states. The rows then
 * stay until the next derivation.
 */
export async function saveSubjectsForMeeting(
    subjects: Subject[],
    cityId: string,
    councilMeetingId: string,
    /** When given, these replace every discussion tag in the meeting, even
     *  when empty. `undefined` leaves the existing tags alone. */
    utteranceDiscussionStatuses?: SummarizeResult['utteranceDiscussionStatuses'],
    /** `pruneUnmatched` deletes existing agenda subjects that the incoming set
     *  does not account for. The agenda is authoritative, so processAgenda
     *  asks for it; a summary is not, so summarize does not. */
    options: { pruneUnmatched?: boolean } = {},
): Promise<Map<string, string>> {
    const { topicsByName, validSpeakerIds, existingIntroducerIds } = await validateSubjectPersons(subjects, cityId);
    const subjectIdMap = new Map<string, string>();

    // Fetch existing subjects for matching
    const [existingSubjects, meeting] = await Promise.all([
        prisma.subject.findMany({
            where: { councilMeetingId, cityId },
            // `name` feeds the matcher's first pass: it is what identifies a
            // subject across a renumbered agenda.
            select: {
                id: true, agendaItemIndex: true, agendaSectionIndex: true, nonAgendaReason: true, name: true,
                ...heldByOfficeSelect,
            },
        }),
        prisma.councilMeeting.findUnique({ where: { cityId_id: { cityId, id: councilMeetingId } }, select: { noOutOfAgendaItems: true } }),
    ]);

    // What the office entered from its Draft Minutes (issue 1029) outlives every
    // re-run. A non-agenda subject the office holds is updated in place when the
    // result names it, and is never deleted. When the office closed the list of
    // out-of-agenda items, a result cannot add another.
    const held = existingSubjects.filter(isHeldByOffice);
    const heldNonAgenda = held.filter(s => s.nonAgendaReason !== null);
    const heldNonAgendaIds = new Set(heldNonAgenda.map(s => s.id));
    const listClosed = outOfAgendaListClosed(existingSubjects, meeting?.noOutOfAgendaItems ?? false);
    const heldUpdates = matchHeldNonAgendaSubjects(subjects, heldNonAgenda);
    const heldIncoming = new Set(heldUpdates.map(h => h.incoming));
    const dropped = subjects.filter(s => !heldIncoming.has(s) && listClosed && s.agendaItemIndex === 'OUT_OF_AGENDA');
    if (dropped.length > 0) console.log(`saveSubjectsForMeeting: the office closed the out-of-agenda list; dropped ${dropped.length} new out-of-agenda subject(s)`);

    const categorized = categorizeSubjectsForUpsert(
        subjects.filter(s => !heldIncoming.has(s) && !dropped.includes(s)),
        existingSubjects
    );
    const { toCreate, unmatched } = categorized;
    const toUpdate = [...categorized.toUpdate, ...heldUpdates];
    const heldIds = new Set(held.map(s => s.id));
    const toPrune = options.pruneUnmatched ? unmatched.filter(e => !heldIds.has(e.id)).map((e) => e.id) : [];

    // Delete old BEFORE_AGENDA/OUT_OF_AGENDA subjects before creating new ones.
    // These can't be matched by agendaItemIndex (they have null), so without
    // cleanup they'd accumulate on every re-run.
    const nonAgendaSubjectIds = existingSubjects
        .filter(s => s.nonAgendaReason !== null && !heldNonAgendaIds.has(s.id))
        .map(s => s.id);

    console.log(`saveSubjectsForMeeting: ${toUpdate.length} to update, ${toCreate.length} to create, ${nonAgendaSubjectIds.length} non-agenda to replace, ${toPrune.length} to prune, ${existingSubjects.length - toUpdate.length - nonAgendaSubjectIds.length - toPrune.length} existing kept`);
    const officeTitleIds = new Set(existingSubjects.filter(s => s.titleSetByOffice).map(s => s.id));

    await prisma.$transaction(async (tx) => {
        // Delete only auto-generated highlights for subjects being updated or replaced.
        // User-created highlights (createdById is set) are preserved.
        const subjectIdsBeingProcessed = [
            ...toUpdate.map(u => u.existingId),
            ...nonAgendaSubjectIds,
            // A pruned subject's auto highlights would outlive it: the
            // relation is SetNull, not Cascade.
            ...toPrune,
        ];
        if (subjectIdsBeingProcessed.length > 0) {
            await tx.highlight.deleteMany({
                where: { meetingId: councilMeetingId, cityId, subjectId: { in: subjectIdsBeingProcessed }, createdById: null }
            });
        }

        // Delete old non-agenda subjects (will be recreated from incoming data)
        if (nonAgendaSubjectIds.length > 0) {
            await tx.subject.deleteMany({
                where: { id: { in: nonAgendaSubjectIds } }
            });
        }

        // Agenda items the incoming set does not account for. Same
        // transaction as the updates, so a meeting is never briefly missing
        // subjects it is about to keep.
        if (toPrune.length > 0) {
            await tx.subject.deleteMany({ where: { id: { in: toPrune } } });
        }

        // Update matched subjects in-place
        for (const { incoming, existingId } of toUpdate) {
            const locationId = incoming.location
                ? await createLocationInTx(tx, incoming.location)
                : undefined;

            const validIntroducedBy = incoming.introducedByPersonId &&
                existingIntroducerIds.has(incoming.introducedByPersonId)
                    ? incoming.introducedByPersonId
                    : undefined;

            if (incoming.introducedByPersonId && !validIntroducedBy) {
                console.warn(`Person ${incoming.introducedByPersonId} not found for subject "${incoming.name}"`);
            }

            const topicId = (incoming.topicLabel ? topicsByName.get(incoming.topicLabel)?.id : undefined) ?? null;

            console.log(`Updating subject "${incoming.name}" (${existingId}) with ${incoming.speakerContributions.length} contributions`);

            // Update the subject record in-place (preserving ID)
            await tx.subject.update({
                where: { id: existingId },
                data: {
                    name: incoming.name,
                    // Carried explicitly: a match can now come from the name,
                    // so a renumbered agenda moves a subject to a different
                    // slot while it keeps its id.
                    agendaItemIndex: typeof incoming.agendaItemIndex === 'number'
                        ? incoming.agendaItemIndex
                        : null,
                    description: incoming.description,
                    // undefined leaves the stored outcome alone; null clears it.
                    outcome: incoming.outcome,
                    // undefined leaves the stored title alone; null clears it. A title
                    // the office set stays as the office set it.
                    agendaItemTitle: officeTitleIds.has(existingId) ? undefined : incoming.agendaItemTitle,
                    // undefined leaves the stored section alone (summarize); null
                    // clears it (a re-run on an agenda that is now one list).
                    ...(incoming.agendaSection !== undefined ? {
                        agendaSectionIndex: incoming.agendaSection?.index ?? null,
                        agendaSectionTitle: incoming.agendaSection?.title ?? null,
                    } : {}),
                    topicId,
                    locationId: locationId ?? null,
                    personId: validIntroducedBy ?? null,
                    topicImportance: incoming.topicImportance,
                    proximityImportance: incoming.proximityImportance,
                    context: incoming.context?.text ?? null,
                    contextCitationUrls: incoming.context?.citationUrls ?? [],
                    // An item the office entered keeps its withdrawn mark, also when the
                    // office changed nothing but the decision: a task that now reads the
                    // item as withdrawn would hide a decision that the office recorded.
                    // The same holds for an arrival or a departure at the item: the
                    // derivation leaves out a withdrawn item, and the change with it.
                    withdrawn: heldIds.has(existingId) ? undefined : incoming.withdrawn ?? false,
                    // Clear discussedIn — will be re-established in pass 2
                    discussedInId: null,
                }
            });

            // Delete old contributions and create new ones
            await tx.speakerContribution.deleteMany({
                where: { subjectId: existingId }
            });

            if (incoming.speakerContributions.length > 0) {
                await tx.speakerContribution.createMany({
                    data: incoming.speakerContributions.map((contrib, index) => ({
                        subjectId: existingId,
                        speakerId: contrib.speakerId && validSpeakerIds.has(contrib.speakerId)
                            ? contrib.speakerId
                            : null,
                        speakerName: contrib.speakerName,
                        text: contrib.text,
                        order: contrib.order ?? index,
                    }))
                });
            }

            const apiIdentifier = incoming.id || incoming.name;
            subjectIdMap.set(apiIdentifier, existingId);

            await createHighlightInTx(tx, {
                subjectId: existingId,
                subjectName: incoming.name,
                cityId,
                councilMeetingId,
                speakerContributions: incoming.speakerContributions
            });
        }

        // Create new subjects (BEFORE_AGENDA, OUT_OF_AGENDA, or unmatched numeric)
        for (const subject of toCreate) {
            const locationId = subject.location
                ? await createLocationInTx(tx, subject.location)
                : undefined;

            const validIntroducedBy = subject.introducedByPersonId &&
                existingIntroducerIds.has(subject.introducedByPersonId)
                    ? subject.introducedByPersonId
                    : undefined;

            if (subject.introducedByPersonId && !validIntroducedBy) {
                console.warn(`Person ${subject.introducedByPersonId} not found for subject "${subject.name}"`);
            }

            console.log(`Creating subject "${subject.name}" with ${subject.speakerContributions.length} contributions`);

            const topic = subject.topicLabel ? topicsByName.get(subject.topicLabel) : undefined;
            const createdSubject = await tx.subject.create({
                data: {
                    name: subject.name,
                    description: subject.description,
                    outcome: subject.outcome,
                    agendaItemTitle: subject.agendaItemTitle,
                    agendaSectionIndex: subject.agendaSection?.index,
                    agendaSectionTitle: subject.agendaSection?.title,
                    councilMeeting: {
                        connect: { cityId_id: { cityId, id: councilMeetingId } }
                    },
                    location: locationId ? { connect: { id: locationId } } : undefined,
                    topic: topic ? { connect: { id: topic.id } } : undefined,
                    agendaItemIndex: typeof subject.agendaItemIndex === 'number'
                        ? subject.agendaItemIndex
                        : undefined,
                    nonAgendaReason: subject.agendaItemIndex === 'BEFORE_AGENDA'
                        ? 'beforeAgenda'
                        : subject.agendaItemIndex === 'OUT_OF_AGENDA'
                            ? 'outOfAgenda'
                            : undefined,
                    withdrawn: subject.withdrawn ?? false,
                    introducedBy: validIntroducedBy
                        ? { connect: { id: validIntroducedBy } }
                        : undefined,
                    topicImportance: subject.topicImportance,
                    proximityImportance: subject.proximityImportance,
                    contributions: {
                        create: subject.speakerContributions.map((contrib, index) => ({
                            speakerId: contrib.speakerId && validSpeakerIds.has(contrib.speakerId)
                                ? contrib.speakerId
                                : null,
                            speakerName: contrib.speakerName,
                            text: contrib.text,
                            order: contrib.order ?? index,
                        }))
                    },
                    context: subject.context?.text,
                    contextCitationUrls: subject.context?.citationUrls
                }
            });

            const apiIdentifier = subject.id || subject.name;
            subjectIdMap.set(apiIdentifier, createdSubject.id);

            await createHighlightInTx(tx, {
                subjectId: createdSubject.id,
                subjectName: subject.name,
                cityId,
                councilMeetingId,
                speakerContributions: subject.speakerContributions
            });
        }

        // Inside the transaction on purpose: the tags must commit with their subjects, or the
        // search index never learns about them. See applyUtteranceDiscussionStatusesInTx.
        // The response tags only some utterances, so the others must lose the tags of the
        // previous run. The reset is in this transaction so that a failure keeps the old tags.
        if (utteranceDiscussionStatuses) {
            await tx.utterance.updateMany({
                where: { speakerSegment: { meetingId: councilMeetingId, cityId } },
                data: { discussionStatus: null, discussionSubjectId: null }
            });
            if (utteranceDiscussionStatuses.length > 0) {
                await applyUtteranceDiscussionStatusesInTx(tx, utteranceDiscussionStatuses, subjectIdMap);
            }
        }
    }, { timeout: 60000 });

    await linkDiscussedInReferences(subjects, subjectIdMap);

    const deletedIds = new Set([...nonAgendaSubjectIds, ...toPrune]);
    const lostDocuments = existingSubjects.filter(s => deletedIds.has(s.id) && withDocument(s.decision) !== null).map(s => s.id);
    if (lostDocuments.length > 0) {
        console.warn(`saveSubjectsForMeeting: ${cityId}/${councilMeetingId} is not derived again: the run deleted ${lostDocuments.length} subject(s) with a linked document (${lostDocuments.join(', ')})`);
        return subjectIdMap;
    }
    // The derivation reads the committed subjects, their tags and the links above,
    // which give the order of discussion. A caller refreshes the pages after this.
    await rederiveMeetingQuietly(cityId, councilMeetingId);

    return subjectIdMap;
}
