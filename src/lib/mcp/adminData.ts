import "server-only";
import { CityLanguage, Prisma, type City } from '@prisma/client';
import { after } from 'next/server';
import { env } from '@/env.mjs';
import { inspectMedia } from '@/lib/tasks/inspectMedia';
import prisma from '@/lib/db/prisma';
import { BadRequestError, ConflictError, NotFoundError } from '@/lib/api/errors';
import { createCityDirect, applyCityUpdateDirect } from '@/lib/db/citiesAdmin';
import { populateCity } from '@/lib/db/cityPopulate';
import { createAdministrativeBodyDirect, editAdministrativeBodyDirect } from '@/lib/db/administrativeBodies';
import { confirmDecisionConventionsDirect } from '@/lib/db/administrativeBodiesInternal';
import { revalidateAfterBodyWrite } from '@/lib/administrativeBodyWrites';
import { revalidateAfterCityWrite } from '@/lib/cityWrites';
import { CITY_SETTINGS_KEYS, type AdministrativeBodyWithSettings, type StoredAdministrativeBody } from '@/lib/db/types';
import type { CityPopulationData } from '@/lib/zod-schemas/cityPopulation';
import { createMeetingWithEffects, updateMeetingWithEffects, type MeetingDetailsEdit } from '@/lib/meetingWrites';
import { pickRecordInput } from '@/lib/meetingLifecycleRules';
import { startMeetingTask } from '@/lib/tasks/startMeetingTask';
import { TASK_CONFIG, type TaskConfig } from '@/lib/tasks/types';
import { completeUpload, startUpload } from '@/lib/uploads';
import { listTranscriptEdits, revertTranscriptEdit } from '@/lib/db/utteranceEdits';
import { revalidateAfterResponse } from '@/lib/cache/afterResponse';
import { cityLanguageSchema, newCityData } from '@/lib/zod-schemas/city';
import { ALL_REALMS, REALMS, getRealmDisplayName } from '@/lib/realm';
import { countCitiesByRealmAndStatus } from '@/lib/db/citiesAdmin';
import { countActiveTopicsByRealm, createRealmTopicsDirect } from '@/lib/db/topicsAdmin';
import type { McpIdentity } from './auth';
import type {
    CompleteUploadToolArgs,
    GetHeldEmailToolArgs,
    ListHeldEmailsToolArgs,
    InspectMediaToolArgs,
    CreateCityToolArgs,
    CreateMeetingToolArgs,
    CreateTopicsToolArgs,
    CreateUploadUrlToolArgs,
    ContractUsageToolArgs,
    CreateOfferToolArgs,
    ListOffersToolArgs,
    UpdateOfferToolArgs,
    ListTranscriptEditsToolArgs,
    RevertTranscriptEditToolArgs,
    DecisionSubjectToolArgs,
    DismissCandidateToolArgs,
    LinkDecisionToolArgs,
    MeetingDecisionsToolArgs,
    StartTaskToolArgs,
    UpdateMeetingToolArgs,
    UpdateCityToolArgs,
    CreateAdministrativeBodyToolArgs,
    UpdateAdministrativeBodyToolArgs,
} from './adminToolSchemas';
import { NO_DECISION_GIVEN_MESSAGE } from './adminToolSchemas';
import { requireAdminAccess, requireAdminRealms, requireBodyRight, requireCityRight, requireMeetingRight, requireRealmRight, requireSuperadmin } from './adminAccess';
import { requireVisibleMeeting } from './gate';
import { mcpTaskSummary } from './taskSummary';
import { requireCityBodies, requireRealmCity } from './realmGuards';
import { cityBaseUrl, currentBaseUrl, currentRealm, rememberCityRealm } from './realm-context';
import { meetingDisplayName, meetingLabel } from '@/lib/meetingName';
import { setMeetingReleaseDirect } from '@/lib/db/meetings';
import { getReleaseOutlook } from '@/lib/notifications/meetingNotifications';
import { getCityTimezone } from '@/lib/db/cityTimezone';
import { recipientNameForms } from '@/lib/utils/authority';
import { parseBoundaryInput } from '@/lib/utils/geojson';
import { isNewsPhase } from '@/lib/notifications/freshness';
import { projectCityProfile } from './data';
import { getRecentAdaLookups } from '@/lib/db/adaLookups';
import { getMeetingDecisionsView } from '@/lib/db/meetingDecisionsView';
import { getHeldDecision, linkCandidate, resetReading, saveDecision, unlinkDecision, type HeldDecision } from '@/lib/db/decisionLinks';
import { dismissCandidate, undismissCandidate } from '@/lib/db/decisionCandidates';
import { getContract, getContractCities, getContracts } from '@/lib/db/contracts';
import { createOfferDirect, getOfferResponder, getOfferTerms, getOfferTermsList, updateOfferDirect, type OfferTerms } from '@/lib/db/offerTerms';
import { getReportMeetings } from '@/lib/db/reportMeetings';
import { contractPeriod, describeContract, describeContractUsage, describeOffer, offerTimeZone } from '@/lib/offers/contractView';
import { findReportContract, getReportContracts } from '@/lib/offers/state';
import { changedOfferTerms, OfferTermsError, resolveOfferTerms, type OfferTermsData, type OfferTermsInput } from '@/lib/offers/offerWrite';
import { DecisionWriteError } from '@/lib/utils/decisionWriteCause';
import { readingStatesFacts, type Issue } from '@/lib/derivation';
import { versionStatesFacts } from '@/lib/decisionReading';
import { writeRefusal } from '@/lib/derivation/persist';
import { rederiveMeetingOnRequest, rederiveMeetingsOfBody } from '@/lib/derivation/rederive';
import { localCalendarDate } from '@/lib/formatters/time';
import { ISSUE_SEVERITY, type IssueSeverity } from '@/lib/derivation/issueCatalogue';
import { issuePerson, issuePersonIds, nameIssue } from '@/lib/derivation/issueText';
import { issueMessageEn } from '@/lib/derivation/issueTextEn';
import { getPersonNames } from '@/lib/db/derivationFacts';
import { declaredCalendarDate } from '@/lib/db/decisionHealthDerive';
import { readingFacts, sameRows } from './decisionReading';
import type { CityChanges, UpdateCityResult } from './citySchemas';
import { holdsEmails } from '@/lib/deployment';
import { isStorageConfigured } from '@/lib/s3';
import { getHeldEmail, listHeldEmails, readableContent } from '@/lib/email/heldEmails';

/**
 * The write side of the MCP server for administrators: meetings and their
 * tasks for a city administrator or for the administrator of the body that
 * meets, cities for a superadmin. Every function authorizes first, with a
 * guard from adminAccess, and only then looks at its arguments. The shared
 * writes below them check nothing.
 */

const meetingUrl = (cityId: string, meetingId: string) => `${cityBaseUrl(cityId)}/${cityId}/${meetingId}`;

// --- Meetings -------------------------------------------------------------

export async function mcpCreateMeeting(identity: McpIdentity, args: CreateMeetingToolArgs) {
    // A body admin creates meetings of their body only; a meeting with no
    // body is the city admin's.
    if (args.administrativeBodyId) {
        await requireBodyRight(identity, 'meeting.manage', args.cityId, args.administrativeBodyId);
    } else {
        await requireCityRight(identity, 'meeting.manage', args.cityId);
    }
    const locale = REALMS[await requireRealmCity(args.cityId)].defaultLocale;
    if (args.administrativeBodyId) {
        await requireCityBodies(args.cityId, [args.administrativeBodyId]);
    }

    const { meeting, processAgendaStatus } = await createMeetingWithEffects(args.cityId, {
        date: new Date(args.dateTime),
        youtubeUrl: args.youtubeUrl,
        agendaUrl: args.agendaUrl,
        municipalMinutesUrl: args.municipalMinutesUrl,
        administrativeBodyId: args.administrativeBodyId,
        processAgenda: args.processAgenda,
        postponedFromId: args.postponedFromId,
        ...pickRecordInput(args),
    });

    const timezone = await getCityTimezone(meeting.cityId);

    return {
        id: meeting.id,
        cityId: meeting.cityId,
        name: meetingLabel(meeting, locale, timezone),
        title: meetingDisplayName(meeting, locale, timezone),
        dateTime: meeting.dateTime.toISOString(),
        administrativeBody: meeting.administrativeBody?.name ?? null,
        released: meeting.released,
        url: meetingUrl(meeting.cityId, meeting.id),
        ...(processAgendaStatus && { processAgendaStatus }),
        next: 'The meeting is saved as a draft: only administrators see it, and no subscriber is notified '
            + 'until it is released. '
            + (meeting.municipalMinutesUrl
                ? 'Start transcribe with start_task: fixTranscript, fixFromMinutes and summarize follow on their own, '
                    + 'and the meeting needs no human review. Use update_meeting with released for publication.'
                : 'Use start_task for processing and update_meeting with released for publication.'),
    };
}

export async function mcpUpdateMeeting(identity: McpIdentity, args: UpdateMeetingToolArgs) {
    // A call with `released` changes the visibility only and returns below.
    await requireMeetingRight(identity, args.released !== undefined ? 'meeting.release' : 'meeting.manage', args.cityId, args.meetingId);
    // Realm-scoped, and an administrator of the meeting passes it for a draft.
    const current = await requireVisibleMeeting(args.cityId, args.meetingId, identity);
    if (args.released !== undefined) {
        const notifications = args.released && !current.released
            ? await getReleaseOutlook(args.cityId, args.meetingId)
            : null;
        const result = args.dryRun
            ? { meeting: { released: current.released }, changed: false }
            : await setMeetingReleaseDirect(args.cityId, args.meetingId, args.released);
        return {
            cityId: args.cityId,
            meetingId: args.meetingId,
            dryRun: args.dryRun ?? false,
            released: result.meeting.released,
            changed: result.changed,
            notifications: args.dryRun || result.changed ? notifications : null,
            url: meetingUrl(args.cityId, args.meetingId),
            next: args.dryRun
                ? 'Preview only: no visibility change or notifications. Confirm the visibility change with the user before writing.'
                : !result.changed
                    ? 'The meeting already had the requested visibility. No new release notifications were scheduled.'
                    : args.released
                        ? 'The meeting is released. Normal notification rules apply. Public discovery also requires a public city.'
                        : 'The meeting is unreleased. Postponement rules can make an earlier meeting visible again.',
        };
    }
    // A body admin may not move a meeting away from their body, nor take the
    // meeting of another body: the new body needs its own right.
    if (args.administrativeBodyId !== undefined && args.administrativeBodyId !== current.administrativeBodyId) {
        if (args.administrativeBodyId === null) {
            await requireCityRight(identity, 'meeting.manage', args.cityId);
        } else {
            await requireBodyRight(identity, 'meeting.manage', args.cityId, args.administrativeBodyId);
        }
    }
    if (args.administrativeBodyId) {
        await requireCityBodies(args.cityId, [args.administrativeBodyId]);
    }

    const edit: MeetingDetailsEdit = {
        ...(args.dateTime !== undefined && { dateTime: new Date(args.dateTime) }),
        ...(args.youtubeUrl !== undefined && { youtubeUrl: args.youtubeUrl }),
        ...(args.agendaUrl !== undefined && { agendaUrl: args.agendaUrl }),
        ...(args.municipalMinutesUrl !== undefined && { municipalMinutesUrl: args.municipalMinutesUrl }),
        ...(args.administrativeBodyId !== undefined && { administrativeBodyId: args.administrativeBodyId }),
        ...pickRecordInput(args),
    };
    if (Object.keys(edit).length === 0) {
        throw new BadRequestError('Nothing to update: pass at least one field to change.');
    }

    const meeting = await updateMeetingWithEffects(args.cityId, args.meetingId, edit);
    const timezone = await getCityTimezone(meeting.cityId);

    return {
        id: meeting.id,
        cityId: meeting.cityId,
        name: meetingLabel(meeting, current.locale, timezone),
        title: meetingDisplayName(meeting, current.locale, timezone),
        name_en: meetingLabel(meeting, 'en', timezone),
        dateTime: meeting.dateTime.toISOString(),
        youtubeUrl: meeting.youtubeUrl,
        agendaUrl: meeting.agendaUrl,
        municipalMinutesUrl: meeting.municipalMinutesUrl,
        administrativeBody: meeting.administrativeBody?.name ?? null,
        released: meeting.released,
        url: meetingUrl(meeting.cityId, meeting.id),
    };
}

const TASK_NOTIFICATIONS_NOTE = 'processAgenda and summarize email the subscribers when they succeed, only for a released '
    + 'meeting that is still news. get_meeting\'s `notifications` says what they would do now.';

/**
 * The scope of the task type decides where the caller needs `tasks.run`, as
 * on the site: a body grant runs the steps of a meeting. The decisions poll
 * has the meeting scope on the site, for the records keeper of a body. Here
 * it stays the city admin's, as the decision tools stay a superadmin's. The
 * switch has no default case, so a new scope does not compile until it has a
 * case.
 */
function requireTaskStarter(identity: McpIdentity, type: StartTaskToolArgs['type'], cityId: string, meetingId: string): Promise<void> {
    if (type === 'pollDecisions') return requireCityRight(identity, 'admin', cityId);
    const config: TaskConfig = TASK_CONFIG[type];
    switch (config.scope) {
        case 'meeting': return requireMeetingRight(identity, 'tasks.run', cityId, meetingId);
        case 'city': return requireCityRight(identity, 'tasks.run', cityId);
        case 'superadmin': return requireSuperadmin(identity);
    }
}

export async function mcpStartTask(identity: McpIdentity, args: StartTaskToolArgs) {
    const { cityId, meetingId, ...request } = args;
    await requireTaskStarter(identity, request.type, cityId, meetingId);
    await requireVisibleMeeting(cityId, meetingId, identity);

    const task = await startMeetingTask(cityId, meetingId, request);

    return {
        ...mcpTaskSummary({ ...task, error: null }),
        cityId,
        meetingId,
        // The transcribe core stores the video it was given on the meeting.
        ...(request.type === 'transcribe' && request.videoUrl && { youtubeUrl: request.videoUrl }),
        // So does the fixFromMinutes core with the minutes it was given.
        ...(request.type === 'fixFromMinutes' && request.municipalMinutesUrl && { municipalMinutesUrl: request.municipalMinutesUrl }),
        url: meetingUrl(cityId, meetingId),
        // Fixed text, not a read of the meeting: the job is already submitted, and the
        // agent decides before it starts, from get_meeting's live `notifications`.
        ...(isNewsPhase(request.type) && { notifications: TASK_NOTIFICATIONS_NOTE }),
        next: 'The task runs on the task server and takes minutes. Poll get_meeting: its `tasks` list '
            + 'carries the status, and a failed task carries the error.'
            + (request.type === 'pollDecisions'
                ? ' When it succeeds, a superadmin reads get_meeting_decisions for the new candidates and the lookups.'
                : ''),
    };
}

/**
 * A linked decision document, as get_meeting_decisions, get_decision_reading
 * and link_decision answer it. get_meeting_decisions adds who linked it.
 * `publishDate` is the city's calendar date, as on the candidates.
 */
function projectDecisionDocument(decision: Omit<HeldDecision, 'id' | 'extraction'>, timeZone: string) {
    return {
        ada: decision.ada,
        decisionNumber: decision.decisionNumber,
        protocolNumber: decision.protocolNumber,
        title: decision.title,
        pdfUrl: decision.pdfUrl,
        publishDate: decision.publishDate ? localCalendarDate(decision.publishDate, timeZone) : null,
        // A decision without a usable reading adds no attendance or votes.
        read: versionStatesFacts(decision.extractorVersion),
        // What the poll read on the page about its session and its place in
        // it. The date arrives with the candidate, so an unread decision can
        // have one; the item arrives with the reading.
        statedSessionDate: decision.meetingDate ? declaredCalendarDate(decision.meetingDate) : null,
        statedItem: decision.declaredItemNumber === null && decision.declaredOutOfAgenda === null ? null : {
            number: decision.declaredItemNumber,
            outOfAgenda: decision.declaredOutOfAgenda,
        },
        candidateBacked: decision.candidateBacked,
    };
}

/** The issue that refused the write of a derivation, as the decision tools answer it: its code and its sentence. */
const projectRefusal = (refusal: Issue | null) => refusal && { code: refusal.code, message: issueMessageEn(refusal) };

/**
 * The issues of a derivation as the decision tools answer them: the sentence
 * of the decisions page, the member that the issue is about, and the sentence
 * of the document behind it. The names of the people replace their ids, as on
 * the page. A subject that a stated change names and the order does not hold
 * (`UNPLACEABLE_ANCHOR`) keeps its id: the view has the subjects of the order
 * only.
 */
async function projectIssues(cityId: string, issues: readonly Issue[]) {
    const personNames = await getPersonNames(cityId, issuePersonIds(issues));
    const person = (personId: string) => personNames.get(personId);
    return issues.map(raw => {
        const issue = nameIssue(raw, { person, subject: () => undefined });
        return {
            severity: ISSUE_SEVERITY[issue.code],
            code: issue.code,
            subjectId: issue.subjectId ?? null,
            member: issuePerson(issue, person)?.name ?? null,
            message: issueMessageEn(issue),
            quote: issue.rawText ?? null,
        };
    });
}

/**
 * The decisions of one meeting, as a superadmin audits and fixes them: each
 * subject that takes a decision with the one linked to it, the candidates not
 * linked yet, what the recent ΑΔΑ lookups found, and the issues that the
 * decisions page shows. The same view as the decisions route, without the
 * extracted facts and the derived rows: get_decision_reading answers those,
 * for one subject.
 */
export async function mcpGetMeetingDecisions(identity: McpIdentity, args: MeetingDecisionsToolArgs) {
    const { cityId, meetingId } = args;
    await requireSuperadmin(identity);
    const meeting = await requireVisibleMeeting(cityId, meetingId, identity);

    const [view, adaLookups, timeZone] = await Promise.all([
        getMeetingDecisionsView(cityId, meetingId),
        getRecentAdaLookups(cityId, meetingId),
        getCityTimezone(cityId),
    ]);
    const decisionBySubject = new Map(view.decisions.map(d => [d.subjectId, d]));
    const issues = await projectIssues(cityId, view.derivation.issues);

    return {
        cityId,
        meetingId,
        // The city's calendar date, to compare with `statedSessionDate`.
        meetingDate: localCalendarDate(meeting.dateTime, timeZone),
        url: `${meetingUrl(cityId, meetingId)}/decisions`,
        subjects: view.subjects.map(s => {
            const decision = decisionBySubject.get(s.id);
            return {
                subjectId: s.id,
                agendaItemIndex: s.agendaItemIndex,
                outOfAgenda: s.nonAgendaReason === 'outOfAgenda',
                name: s.name,
                decision: decision ? {
                    ...projectDecisionDocument(decision, timeZone),
                    linkedBy: decision.createdBy ? 'person' as const : 'poll' as const,
                } : null,
            };
        }),
        candidates: view.candidates.map(c => ({
            candidateId: c.id,
            ada: c.ada,
            decisionNumber: c.decisionNumber,
            title: c.title,
            pdfUrl: c.pdfUrl,
            publishDate: c.publishDate,
            proposedSubjectId: c.subjectId,
            confidence: c.confidence,
            linkedElsewhere: c.conflict,
        })),
        adaLookups: adaLookups.map(l => ({
            ada: l.ada,
            taskId: l.taskId,
            requestedAt: l.requestedAt.toISOString(),
            outcome: l.outcome,
        })),
        issues,
    };
}

/**
 * What one linked decision says and what the site made of it: the facts that
 * the reader stored from the page, the attendance and the votes that the
 * derivation produces for the subject now, and the issues of the subject. The
 * same view as the decisions page in its audit mode, for one subject.
 */
export async function mcpGetDecisionReading(identity: McpIdentity, args: DecisionSubjectToolArgs) {
    const { cityId, meetingId, subjectId } = args;
    await requireSuperadmin(identity);
    const meeting = await requireVisibleMeeting(cityId, meetingId, identity);

    const [view, timeZone] = await Promise.all([getMeetingDecisionsView(cityId, meetingId), getCityTimezone(cityId)]);
    const subject = view.subjects.find(s => s.id === subjectId);
    if (!subject) {
        throw new NotFoundError(`No subject ${subjectId} takes a decision in this meeting. get_meeting_decisions lists the subjects.`);
    }
    // One row, so the document and the reading are of the same decision. The view leaves the reading out.
    const decision = await getHeldDecision(subjectId);
    const refusal = writeRefusal(view.derivation);
    const subjectIssues = view.derivation.issues.filter(issue => issue.subjectId === subjectId);
    const attendance = view.derivation.attendance.filter(row => row.subjectId === subjectId);
    const votes = view.derivation.votes.filter(row => row.subjectId === subjectId);
    const stored = view.extractedData.find(data => data.subjectId === subjectId) ?? { attendance: [], votes: [] };
    // A refused derivation produces no rows, so the rows on the site are not compared with it.
    const storedIsCurrent = refusal ? null
        : sameRows(stored.attendance.map(a => ({ personId: a.personId, value: a.status })), attendance.map(a => ({ personId: a.personId, value: a.status })))
        && sameRows(stored.votes.map(v => ({ personId: v.personId, value: v.voteType })), votes.map(v => ({ personId: v.personId, value: v.voteType })));

    const [personNames, issues] = await Promise.all([
        getPersonNames(cityId, [...attendance.map(a => a.personId), ...votes.map(v => v.personId)]),
        projectIssues(cityId, subjectIssues),
    ]);
    const nameOf = (personId: string) => personNames.get(personId) ?? null;

    return {
        cityId,
        meetingId,
        subjectId,
        meetingDate: localCalendarDate(meeting.dateTime, timeZone),
        url: `${meetingUrl(cityId, meetingId)}/decisions`,
        subject: {
            agendaItemIndex: subject.agendaItemIndex,
            outOfAgenda: subject.nonAgendaReason === 'outOfAgenda',
            name: subject.name,
        },
        decision: decision && projectDecisionDocument(decision, timeZone),
        reading: decision && readingStatesFacts(decision) ? {
            extractorVersion: decision.extractorVersion,
            stated: readingFacts(decision.extraction),
        } : null,
        derived: {
            refusal: projectRefusal(refusal),
            attendance: attendance.map(a => ({ personId: a.personId, person: nameOf(a.personId), status: a.status, origin: a.origin })),
            votes: votes.map(v => ({ personId: v.personId, person: nameOf(v.personId), vote: v.voteType, origin: v.origin })),
        },
        stored: {
            current: storedIsCurrent,
            // The rows on the site, when they are not the rows above.
            attendance: storedIsCurrent ? null : stored.attendance.map(a => ({ personId: a.personId, person: a.personName, status: a.status })),
            votes: storedIsCurrent ? null : stored.votes.map(v => ({ personId: v.personId, person: v.personName, vote: v.voteType })),
        },
        issues,
    };
}

/**
 * Derive the attendance and the votes of a meeting again from the stored
 * readings, and replace the rows on the site. The «Re-derive» button of the
 * decisions page does the same. Nothing is fetched and no document is read.
 */
export async function mcpRederiveMeeting(identity: McpIdentity, args: MeetingDecisionsToolArgs) {
    const { cityId, meetingId } = args;
    await requireSuperadmin(identity);
    await requireVisibleMeeting(cityId, meetingId, identity);

    const output = await rederiveMeetingOnRequest(cityId, meetingId);
    const refusal = writeRefusal(output);
    const issueCount = (severity: IssueSeverity) => output.issues.filter(issue => ISSUE_SEVERITY[issue.code] === severity).length;

    return {
        cityId,
        meetingId,
        url: `${meetingUrl(cityId, meetingId)}/decisions`,
        written: !refusal,
        // A refused derivation changes nothing: the rows on the site stand.
        refusal: projectRefusal(refusal),
        rows: {
            subjectAttendance: output.attendance.length,
            subjectVotes: output.votes.length,
            meetingAttendance: output.rollCall.length,
            attendanceEvents: output.events.length,
        },
        // get_meeting_decisions has each issue.
        issueCounts: { error: issueCount('error'), warning: issueCount('warning'), info: issueCount('info') },
    };
}

/**
 * Clear the reading of the decision of one subject, as «Reset extraction» on
 * the decisions page does. The link stays.
 */
export async function mcpResetDecisionReading(identity: McpIdentity, args: DecisionSubjectToolArgs) {
    const { cityId, meetingId, subjectId } = args;
    await requireSuperadmin(identity);
    await requireVisibleMeeting(cityId, meetingId, identity);

    let held: HeldDecision | null;
    try {
        held = await resetReading(cityId, meetingId, subjectId);
    } catch (error) {
        linkRefusal(error);
    }
    return {
        cityId,
        meetingId,
        subjectId,
        url: `${meetingUrl(cityId, meetingId)}/decisions`,
        reset: held !== null,
        ada: held?.ada ?? null,
        next: held
            ? 'The decision is linked and not read. start_task with pollDecisions on this meeting reads the document again. '
                + 'get_decision_reading shows what the derivation produces for the subject without the reading.'
            : 'The subject holds no decision, so nothing was cleared.',
    };
}

/** A refused decision write as an error that tells the assistant what to do next. */
function linkRefusal(error: unknown): never {
    if (!(error instanceof DecisionWriteError)) throw error;
    const { code, subjectId } = error.writeCause;
    if (code === 'subjectNotFound' || code === 'candidateNotFound') throw new NotFoundError(error.message);
    if (code === 'subjectHasDecision') {
        throw new ConflictError('The subject already holds another decision. To correct the number of that '
            + 'decision, pass its pdfUrl as get_meeting_decisions gives it. To swap it for another document, '
            + 'confirm with the user, then pass replace. A decision that has an ΑΔΑ is linked by its candidateId, '
            + 'not by a URL.');
    }
    const holder = subjectId ? ` The subject that holds it: ${subjectId}. Unlink it there first, or link another document.` : '';
    throw new ConflictError(`${error.message}.${holder}`);
}

/**
 * Link a decision to a subject: a candidate of the meeting, or a document by
 * its URL. A subject that holds another decision is refused unless the
 * caller passes replace: an assistant never overwrites a link it did not see.
 */
export async function mcpLinkDecision(identity: McpIdentity, args: LinkDecisionToolArgs) {
    const { cityId, meetingId, subjectId, candidateId, replace } = args;
    await requireSuperadmin(identity);
    await requireVisibleMeeting(cityId, meetingId, identity);
    const userId = identity?.userId;

    try {
        if (candidateId) {
            await linkCandidate(cityId, meetingId, { candidateId, subjectId }, { userId, replace });
        } else {
            // The schema asks for one of the two; this keeps the type narrow.
            if (!args.pdfUrl) throw new BadRequestError(`${NO_DECISION_GIVEN_MESSAGE}.`);
            // A write with the PDF that the subject holds corrects that decision.
            // The fields that the caller leaves out stay as they are, so a new
            // number does not erase the title or the publication date. The ΑΔΑ
            // always stays: the tool takes none, and another one is another document.
            const held = await getHeldDecision(subjectId);
            const kept = held?.pdfUrl === args.pdfUrl ? held : null;
            await saveDecision(cityId, meetingId, {
                subjectId,
                pdfUrl: args.pdfUrl,
                decisionNumber: args.decisionNumber ?? kept?.decisionNumber ?? undefined,
                protocolNumber: args.protocolNumber ?? kept?.protocolNumber ?? undefined,
                ada: kept?.ada ?? undefined,
                title: args.title ?? kept?.title ?? undefined,
                publishDate: kept?.publishDate ?? undefined,
                createdById: userId,
            }, replace ? 'replace' : 'refuse');
        }
    } catch (error) {
        linkRefusal(error);
    }

    const [held, timeZone] = await Promise.all([getHeldDecision(subjectId), getCityTimezone(cityId)]);
    const decision = held && projectDecisionDocument(held, timeZone);
    return {
        cityId,
        meetingId,
        subjectId,
        decision,
        url: `${meetingUrl(cityId, meetingId)}/decisions`,
        next: decision?.read
            ? 'The decision keeps its reading, so its attendance and votes still count. No poll is needed.'
            : 'The linked document is not read yet, and the minutes need its attendance and votes. When '
                + 'you link more decisions of this meeting, do that first. Then, after the last link, start one '
                + 'pollDecisions with start_task: it reads every linked decision of the meeting that is not read yet.',
    };
}

/** Remove the decision of a subject. A candidate that backed it returns to the meeting. */
export async function mcpUnlinkDecision(identity: McpIdentity, args: DecisionSubjectToolArgs) {
    const { cityId, meetingId, subjectId } = args;
    await requireSuperadmin(identity);
    await requireVisibleMeeting(cityId, meetingId, identity);

    let unlinked: { candidateReturned: boolean };
    try {
        unlinked = await unlinkDecision(cityId, meetingId, subjectId);
    } catch (error) {
        linkRefusal(error);
    }
    return {
        cityId,
        meetingId,
        subjectId,
        decision: null,
        candidateReturned: unlinked.candidateReturned,
        url: `${meetingUrl(cityId, meetingId)}/decisions`,
    };
}

/**
 * Dismiss a candidate that belongs to no subject of the meeting, or restore
 * one dismissed by mistake. A dismissed candidate stays dismissed through
 * later polls.
 */
export async function mcpDismissCandidate(identity: McpIdentity, args: DismissCandidateToolArgs) {
    const { cityId, meetingId, candidateId, restore } = args;
    await requireSuperadmin(identity);
    await requireVisibleMeeting(cityId, meetingId, identity);

    try {
        await (restore ? undismissCandidate : dismissCandidate)(cityId, meetingId, candidateId);
    } catch (error) {
        linkRefusal(error);
    }
    return { cityId, meetingId, candidateId, dismissed: !restore, url: `${meetingUrl(cityId, meetingId)}/decisions` };
}

/** Where an uploaded file goes next, per kind. */
const UPLOAD_NEXT_STEP: Record<CreateUploadUrlToolArgs['kind'], string> = {
    agenda: 'pass publicUrl as agendaUrl to create_meeting or update_meeting.',
    recording: 'pass publicUrl as youtubeUrl (the recording of the meeting) to create_meeting or update_meeting, '
        + 'or as videoUrl to start_task with type transcribe.',
    municipalMinutes: 'pass publicUrl as municipalMinutesUrl to update_meeting of the same meeting, '
        + 'or to start_task with type fixFromMinutes. The file stays private: nobody can read it at publicUrl, '
        + 'and the task server gets a signed URL for this meeting only.',
    decision: 'pass publicUrl as pdfUrl, with the decision number, to link_decision (superadmin only).',
};

/**
 * Upload URLs for a meeting file, with the same naming, formats and size
 * limits as the upload of the meeting admin page (lib/uploads).
 */
export async function mcpCreateUploadUrl(identity: McpIdentity, args: CreateUploadUrlToolArgs) {
    await requireCityRight(identity, 'meeting.manage', args.cityId);
    await requireRealmCity(args.cityId);
    if (args.kind === 'municipalMinutes' && !args.meetingId) {
        throw new BadRequestError('Minutes need a meetingId: the task server reads only the minutes that were uploaded '
            + 'for their meeting. Create the meeting first.');
    }
    if (args.meetingId) await requireVisibleMeeting(args.cityId, args.meetingId, identity);

    const plan = await startUpload(
        { cityId: args.cityId, kind: args.kind, identifier: args.identifier, councilMeetingId: args.meetingId },
        args.format, args.sizeBytes,
    );
    const next = plan.completion
        ? 'Split the file into parts of partSize bytes, e.g. `split -b <partSize> -d -a 3 --numeric-suffixes=1 '
            + '<file> <file>.part-`; the last part takes the rest. Send each part with a PUT to the uploadUrl of its '
            + 'partNumber, with no headers, within expiresIn seconds. Then call complete_upload with cityId, key, '
            + 'sizeBytes and the two completion fields: the file does not exist until then. After that, '
        : 'Send the file with a PUT to the uploadUrl of part 1, with exactly these headers, within expiresIn '
            + `seconds.${'x-amz-acl' in plan.headers ? ' Without the x-amz-acl header the bucket refuses the file.' : ''} Then `;
    return { ...plan, next: next + UPLOAD_NEXT_STEP[args.kind] };
}

export async function mcpCompleteUpload(identity: McpIdentity, args: CompleteUploadToolArgs) {
    await requireCityRight(identity, 'meeting.manage', args.cityId);
    await requireRealmCity(args.cityId);
    if (!args.key.startsWith(`uploads/${args.cityId}_`)) {
        throw new BadRequestError(`The key ${args.key} is not an upload of ${args.cityId}`);
    }

    const done = await completeUpload(args);
    return {
        ...done,
        next: 'The file is at publicUrl: public for an agenda or a recording, private for minutes. Use it as the next '
            + 'step of create_upload_url said: agendaUrl for an agenda, youtubeUrl or the videoUrl of start_task for a '
            + 'recording, municipalMinutesUrl of the same meeting for minutes.',
    };
}

// --- Transcript edits ----------------------------------------------------

/** What a listed edit carries, with the moment in the recording to open. */
function describeEdit(cityId: string, meetingId: string, edit: Awaited<ReturnType<typeof listTranscriptEdits>>[number]) {
    return {
        ...edit,
        createdAt: edit.createdAt.toISOString(),
        url: `${meetingUrl(cityId, meetingId)}/transcript?t=${Math.floor(edit.startTimestamp)}`,
    };
}

export async function mcpListTranscriptEdits(identity: McpIdentity, args: ListTranscriptEditsToolArgs) {
    await requireMeetingRight(identity, 'admin', args.cityId, args.meetingId);
    await requireVisibleMeeting(args.cityId, args.meetingId, identity);
    const edits = await listTranscriptEdits(args.cityId, args.meetingId, args.taskId);
    return {
        cityId: args.cityId,
        meetingId: args.meetingId,
        count: edits.length,
        edits: edits.map(edit => describeEdit(args.cityId, args.meetingId, edit)),
    };
}

export async function mcpRevertTranscriptEdit(identity: McpIdentity, args: RevertTranscriptEditToolArgs) {
    await requireMeetingRight(identity, 'admin', args.cityId, args.meetingId);
    await requireVisibleMeeting(args.cityId, args.meetingId, identity);
    const userId = identity?.userId ?? null;
    const revert = await revertTranscriptEdit(args.cityId, args.meetingId, args.editId, userId);
    revalidateAfterResponse({ tags: [`city:${args.cityId}:meetings`] });
    return {
        ...describeEdit(args.cityId, args.meetingId, revert),
        next: 'The text from before the edit is back, recorded as your edit. The speaker of the utterance is unchanged.',
    };
}

// --- Cities ---------------------------------------------------------------

/**
 * The unique index is the check: a lookup first would leave a window where
 * two creates both pass it, and the loser would then read as an internal
 * error rather than as a taken id.
 */
async function createCityOrConflict(data: Parameters<typeof createCityDirect>[0]): Promise<City> {
    try {
        return await createCityDirect(data);
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new ConflictError(`A city with the id "${data.id}" already exists.`);
        }
        throw error;
    }
}

export async function mcpUpdateCity(identity: McpIdentity, { cityId, status, geojson, ...settings }: UpdateCityToolArgs): Promise<UpdateCityResult> {
    await requireAdminAccess(identity);
    const realm = await requireRealmCity(cityId);
    // The settings stay with the superadmin, as before the roles.
    if (Object.values(settings).some(value => value !== undefined)) await requireSuperadmin(identity);
    let geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon | undefined;
    if (geojson !== undefined) {
        await requireCityRight(identity, 'admin', cityId);
        const boundary = parseBoundaryInput(geojson);
        if (!boundary.ok) throw new BadRequestError(`Invalid boundary GeoJSON: ${boundary.error}. Supply the municipality's WGS84 Polygon or MultiPolygon.`);
        geometry = boundary.geometry;
    } else {
        // The status is the realm's, as on the city form: a city admin must
        // not make their city a customer.
        await requireRealmRight(identity, 'admin', realm);
    }
    let outcome: Awaited<ReturnType<typeof applyCityUpdateDirect>>;
    try {
        outcome = await applyCityUpdateDirect(cityId, geometry !== undefined ? { geometry, settings } : status === 'demo' ? { status, settings } : { settings });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
            throw new ConflictError('Only a pending or demo city can be published as a demo. Check list_cities with includePending before retrying. Nothing was saved.');
        }
        throw error;
    }
    rememberCityRealm(cityId, realm);
    const { before, after } = outcome;
    const changes: CityChanges = {};
    if (outcome.boundaryChanged) {
        revalidateAfterResponse({ blockingTags: [`city:${cityId}:geometry`] });
        // A saved polygon always has a non-null summary.
        if (!after.boundary) throw new Error('Missing boundary after successful write');
        changes.boundary = { before: before.boundary, after: after.boundary };
    }
    if (after.status !== before.status) changes.status = { before: before.status, after: 'demo' };
    for (const key of CITY_SETTINGS_KEYS) {
        if (after.settings[key] !== before.settings[key]) Object.assign(changes, { [key]: { before: before.settings[key], after: after.settings[key] } });
    }
    if (outcome.changed) revalidateAfterCityWrite({ id: cityId, realm }, { discoveryChanged: Boolean(changes.boundary || changes.status), blocking: true });
    return { city: await projectCityProfile(outcome.city, after.boundary, identity), changed: outcome.changed, changes };
}

export async function mcpCreateCity(identity: McpIdentity, args: CreateCityToolArgs) {
    // The city goes to the connector's realm unless the caller names
    // another. A superadmin adds a city to any realm, a realm admin to their
    // own. The fields a tool does not offer take the defaults of the site's
    // form, and `pending` keeps the city off every public page.
    const realm = args.realm ?? currentRealm();
    await requireRealmRight(identity, 'admin', realm);
    // English is also a fallback UI locale, so it cannot establish the
    // council's content language. Require it explicitly on English-UI realms.
    const uiLocale = REALMS[realm].defaultLocale;
    const realmLanguage = uiLocale === 'en' ? undefined : cityLanguageSchema.parse(uiLocale);
    const language = args.language ?? realmLanguage;
    if (!language) {
        throw new BadRequestError(
            `The ${realm} realm has no default content language. Pass "language", the language the council meets in: one of ${Object.values(CityLanguage).join(', ')}. A council that meets in another language cannot be added yet.`,
        );
    }
    const city = await createCityOrConflict(newCityData({ ...args, language, realm }));

    // The old id list is a 404 for the URL this answer carries, so the next
    // request must not be served from it.
    revalidateAfterResponse({ blockingTags: ['cities:all'] });

    rememberCityRealm(city.id, city.realm);
    return {
        id: city.id,
        name: city.name,
        status: city.status,
        realm: city.realm,
        language: city.language,
        url: `${cityBaseUrl(city.id)}/${city.id}`,
        next: 'The city is saved as pending, so it is not public. Fill it with populate_city and save its verified boundary with update_city using geojson. '
            + `Add the logo on the site: ${currentBaseUrl()}/admin/cities.`,
    };
}

// --- Administrative bodies -----------------------------------------------

/** The settings of a body that the body tools write, and the page of the body. */
function projectAdministrativeBody(body: AdministrativeBodyWithSettings) {
    return {
        id: body.id,
        cityId: body.cityId,
        name: body.name,
        name_en: body.name_en,
        type: body.type,
        tier: body.tier,
        notificationBehavior: body.notificationBehavior,
        youtubeChannelUrl: body.youtubeChannelUrl,
        diavgeiaUnitIds: body.diavgeiaUnitIds,
        place: body.place,
        decisionConventions: body.decisionConventions,
        url: `${cityBaseUrl(body.cityId)}/${body.cityId}/bodies/${body.id}`,
    };
}

const BODY_SETTINGS_ON_SITE = 'The document send settings and the transcript review setting are on the admin page of the city.';
const CONVENTIONS_SAVED = 'The attendance and the votes of the meetings of the body are derived again in the background, from the readings they hold. '
    + 'No page was read: a decision with no reading gets one at the next pollDecisions of its meeting, which is billed. '
    + 'A decision that was already read keeps that reading: reset_decision_reading clears it, and the next poll reads it again. ';
const CONVENTIONS_MISSING = 'The body has no decision conventions: a poll reads none of its decisions until update_administrative_body sets them. ';

export async function mcpCreateAdministrativeBody(identity: McpIdentity, { cityId, ...body }: CreateAdministrativeBodyToolArgs) {
    await requireSuperadmin(identity);
    await requireRealmCity(cityId);
    const created = await createAdministrativeBodyDirect({ ...body, cityId });
    await revalidateAfterBodyWrite(null, created);
    return {
        administrativeBody: projectAdministrativeBody(created),
        next: 'Pass its id as administrativeBodyId to create_meeting. ' + CONVENTIONS_MISSING + BODY_SETTINGS_ON_SITE,
    };
}

/**
 * The fields that a body update changed, with the stored value before it, so that an assistant can
 * report the change or restore the value.
 */
function bodyChanges(edit: Omit<UpdateAdministrativeBodyToolArgs, 'cityId' | 'bodyId' | 'decisionConventions'>, before: StoredAdministrativeBody, after: AdministrativeBodyWithSettings) {
    const keys = Object.keys(edit) as (keyof typeof edit)[];
    return Object.fromEntries(keys
        .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        .map(key => [key, { before: before[key], after: after[key] }]));
}

export async function mcpUpdateAdministrativeBody(identity: McpIdentity, { cityId, bodyId, decisionConventions, ...edit }: UpdateAdministrativeBodyToolArgs) {
    await requireSuperadmin(identity);
    const { userId } = await requireAdminAccess(identity);
    await requireRealmCity(cityId);
    await requireCityBodies(cityId, [bodyId]);
    const { before, body } = await editAdministrativeBodyDirect(bodyId, edit);
    // Before the second write: a retry of the same edit moves nothing, so it would not refresh the lists.
    await revalidateAfterBodyWrite(before, body);
    const changes = bodyChanges(edit, before, body);
    if (!decisionConventions) {
        return { administrativeBody: projectAdministrativeBody(body), changes, next: BODY_SETTINGS_ON_SITE };
    }

    const { survey, ...values } = decisionConventions;
    const confirmed = await confirmDecisionConventionsDirect(bodyId, {
        ...values,
        version: 1,
        provenance: { ...(survey ?? body.decisionConventions?.provenance), source: 'manual' },
    }, userId);
    // Through after(), as the conventions form does: a body can hold hundreds of meetings.
    after(() => rederiveMeetingsOfBody(bodyId));
    return {
        administrativeBody: projectAdministrativeBody(confirmed),
        changes: { ...changes, decisionConventions: { before: body.decisionConventions, after: confirmed.decisionConventions } },
        next: CONVENTIONS_SAVED + BODY_SETTINGS_ON_SITE,
    };
}

/**
 * The realms the caller may add a city to, every one for a superadmin:
 * where each one is served, which UI language it shows, and how many cities
 * it has in each status.
 */
export async function mcpListRealms(identity: McpIdentity) {
    const administered = await requireAdminRealms(identity);
    const [counts, topicCounts] = await Promise.all([countCitiesByRealmAndStatus(), countActiveTopicsByRealm()]);
    const cityCount = (realm: string, status: string) =>
        counts.find((row) => row.realm === realm && row.status === status)?._count._all ?? 0;
    return {
        realms: ALL_REALMS.filter((realm) => administered === null || administered.includes(realm)).map((realm) => ({
            realm,
            country: REALMS[realm].country,
            countryName: getRealmDisplayName(realm, 'en'),
            domain: REALMS[realm].domain,
            uiLanguage: REALMS[realm].defaultLocale,
            stage: REALMS[realm].stage,
            thisConnection: realm === currentRealm(),
            cities: {
                supported: cityCount(realm, 'supported'),
                demo: cityCount(realm, 'demo'),
                pending: cityCount(realm, 'pending'),
            },
            topics: topicCounts.find((row) => row.realm === realm)?._count._all ?? 0,
        })),
        next: 'Pass a realm to create_city to add a city there, and to list_cities (with includePending) to see its cities. '
            + 'The UI language is the site\'s; the language a council speaks is set per city. '
            + '`topics` counts the active topics of the realm: with none, processAgenda and summarize give no subject a topic. Add them with create_topics.',
    };
}

/**
 * Add topics to the taxonomy of a realm, as the topic form of /admin/topics
 * does one at a time.
 */
export async function mcpCreateTopics(identity: McpIdentity, args: CreateTopicsToolArgs) {
    await requireRealmRight(identity, 'admin', args.realm);
    const { created, skipped } = await createRealmTopicsDirect(args.realm, args.topics);
    revalidateAfterResponse({ paths: [{ path: '/admin/topics' }] });
    return {
        realm: args.realm,
        created,
        skipped,
        next: (skipped.length
            ? 'For each skipped topic, the realm already had `existing`, and it stays as it is. '
            : '')
            + (skipped.some((topic) => topic.existing.deprecated)
                ? 'A skipped topic marked deprecated is not offered to processAgenda or summarize: un-deprecate it on the site to use it. '
                : '')
            + `Edit or deprecate a topic on the site: ${currentBaseUrl()}/admin/topics.`,
    };
}

export async function mcpPopulateCity(
    identity: McpIdentity,
    data: CityPopulationData
) {
    await requireCityRight(identity, 'admin', data.cityId);
    await requireRealmCity(data.cityId);

    const stats = await populateCity(data);
    revalidateAfterResponse({ tags: [`city:${data.cityId}`] });

    return {
        cityId: data.cityId,
        ...stats,
        url: `${cityBaseUrl(data.cityId)}/${data.cityId}`,
        next: 'The city stays pending. After checking the import and obtaining approval to publish, an admin of the realm can call update_city with status: "demo", if the realm has no supported city.',
    };
}

export async function mcpInspectMedia(identity: McpIdentity, args: InspectMediaToolArgs) {
    await requireAdminAccess(identity);
    return inspectMedia(args);
}

/**
 * Every contract with a municipality, for the finance of the team: the
 * period, the prices and the ceiling. The contact details of an offer stay
 * out (see contractSelect).
 */
export async function mcpListContracts(identity: McpIdentity) {
    await requireSuperadmin(identity);
    const contracts = await getContracts();
    const cities = await getContractCities(contracts.flatMap(contract => contract.cityId ?? []));
    return {
        contracts: contracts.map(contract => describeContract(contract, cities.get(contract.cityId ?? ''))),
        next: 'Amounts are in EUR without VAT. `ceiling` is the value of the contract when the municipality uses every hour. '
            + 'The prices per month are fixed; the hours are charged on real use: read get_contract_usage for the use '
            + 'and the amount of a period.',
    };
}

/**
 * The real use of one contract in a period, priced as the progress report
 * prices it: the same meetings (getReportMeetings), the same functions, and the
 * same match of a period to a contract (findReportContract). A period that the
 * match does not give to this contract has no amount.
 */
export async function mcpGetContractUsage(identity: McpIdentity, args: ContractUsageToolArgs) {
    await requireSuperadmin(identity);
    const contract = await getContract(args.contractId);
    if (!contract) throw new NotFoundError('Contract not found. Read list_contracts for the ids.');
    const city = contract.cityId ? (await getContractCities([contract.cityId])).get(contract.cityId) : undefined;
    if (!city) throw new BadRequestError('This contract has no city, so it has no meetings.');

    const whole = contractPeriod(contract, city);
    const period = { from: args.from ?? whole.from, to: args.to ?? whole.to };
    if (!args.to && period.from > whole.to) {
        throw new BadRequestError(
            `\`to\` defaults to the endDate of the contract, ${whole.to}, and \`from\` is after it: ${period.from}. `
            + 'Pass `to`, the last day of the period.',
        );
    }
    if (!args.from && period.to < whole.from) {
        throw new BadRequestError(
            `\`from\` defaults to the startDate of the contract, ${whole.from}, and \`to\` is before it: ${period.to}. `
            + 'Pass `from`, the first day of the period.',
        );
    }
    // A period of one day is valid: `to` is the last day of the period, not the day after it.
    if (period.from > period.to) throw new BadRequestError(`The period ends before it starts: ${period.from} to ${period.to}.`);

    const cityContracts = getReportContracts(await getContracts(city.id), city.timezone);
    const match = findReportContract(cityContracts, period).contract;
    if (match?.offer.id !== contract.id) {
        const contractDays = cityContracts.map(({ offer, startDay, lastDay }) => `${offer.id} from ${startDay} to ${lastDay}`);
        throw new BadRequestError(
            `Contract ${contract.id} has no amount for the period ${period.from} to ${period.to}: the period has days outside `
            + 'the contract, or days of a second signed contract. Call once for each contract, with days of that contract only. '
            + `The signed contracts of the city: ${contractDays.join('; ')}.`,
        );
    }

    return describeContractUsage(contract, city, period, await getReportMeetings(city, period.from, period.to));
}

/**
 * Every offer, signed or not, with the terms that a write tool sets. The
 * contact details of an offer stay out (see offerTermsSelect).
 */
export async function mcpListOffers(identity: McpIdentity, args: ListOffersToolArgs) {
    await requireSuperadmin(identity);
    const offers = await getOfferTermsList(args.cityId);
    const cities = await getContractCities([...new Set(offers.flatMap(offer => offer.cityId ?? []))]);
    const byCity = Map.groupBy(offers, offer => offer.cityId);
    return {
        offers: offers.map(offer => describeOffer(offer, cities.get(offer.cityId ?? ''), byCity.get(offer.cityId) ?? [], currentBaseUrl())),
        next: 'Amounts are in EUR without VAT. An offer with state pending or superseded is not a contract. '
            + 'To change the terms of an offer, call update_offer with its id.',
    };
}

/** The city of an offer, or a refusal: an offer never names a city that the site does not have. */
async function offerCity(cityId: string | null) {
    if (!cityId) return undefined;
    const city = (await getContractCities([cityId])).get(cityId);
    if (!city) throw new BadRequestError(`City ${cityId} does not exist. Read list_cities for the ids.`);
    return city;
}

function resolveTerms(current: OfferTermsData | null, input: OfferTermsInput, timeZone: string, storedZone?: string): OfferTermsData {
    try {
        return resolveOfferTerms(current, input, timeZone, storedZone);
    } catch (error) {
        if (error instanceof OfferTermsError) throw new BadRequestError(error.message);
        throw error;
    }
}

async function describeStoredOffer(offer: OfferTerms, city: Awaited<ReturnType<typeof offerCity>>) {
    const cityOffers = offer.cityId ? await getOfferTermsList(offer.cityId) : [];
    return describeOffer(offer, city, cityOffers, currentBaseUrl());
}

/**
 * A new offer, at the current pricing version. The contact of the offer
 * letter is the account of the caller unless the call names one, as the
 * offer form fills it.
 */
export async function mcpCreateOffer(identity: McpIdentity, args: CreateOfferToolArgs) {
    await requireSuperadmin(identity);
    const { respondToName, respondToEmail, respondToPhone, ...terms } = args;
    const city = await offerCity(terms.cityId ?? null);
    const data = resolveTerms(null, { ...terms, recipientName: terms.recipientName ?? (city && recipientNameForms(city.name_municipality).accusative) }, offerTimeZone(city));

    const contactGiven = respondToName && respondToEmail && respondToPhone;
    // The letter is public: the account of a program is not a contact for a municipality.
    if (!contactGiven && identity!.machineName) {
        throw new BadRequestError('A machine account is not a contact for an offer letter. Pass respondToName, respondToEmail and respondToPhone.');
    }
    const responder = contactGiven ? null : await getOfferResponder(identity!.userId);
    const contact = {
        respondToName: respondToName ?? responder?.name,
        respondToEmail: respondToEmail ?? responder?.email,
        respondToPhone: respondToPhone ?? responder?.phone,
    };
    const missing = Object.entries(contact).flatMap(([field, value]) => value ? [] : [field]);
    if (missing.length > 0) {
        throw new BadRequestError(`Your account has no value for ${missing.join(', ')}, and the offer letter needs it. Pass it in the call.`);
    }

    const offer = await createOfferDirect({
        ...data,
        respondToName: contact.respondToName!,
        respondToEmail: contact.respondToEmail!,
        respondToPhone: contact.respondToPhone!,
    });
    return { offer: await describeStoredOffer(offer, city) };
}

/**
 * Change the terms of an offer. Only the terms that the call holds change,
 * and the offer keeps its pricing version, as on the offer form: a change
 * such as a new ΑΔΑΜ must not price a contract again.
 */
export async function mcpUpdateOffer(identity: McpIdentity, args: UpdateOfferToolArgs) {
    await requireSuperadmin(identity);
    const { offerId, respondToName, respondToEmail, respondToPhone, ...terms } = args;
    const current = await getOfferTerms(offerId);
    if (!current) throw new NotFoundError('Offer not found. Read list_offers for the ids.');

    // The stored dates are days in the zone of the stored city, or in the Greek zone when there is none.
    const storedCity = current.cityId ? (await getContractCities([current.cityId])).get(current.cityId) : undefined;
    // Only a city that the call names must exist: an old offer can name a city that the site no longer has.
    const city = terms.cityId !== undefined ? await offerCity(terms.cityId) : storedCity;
    const changes = changedOfferTerms(current, resolveTerms(current, terms, offerTimeZone(city), offerTimeZone(storedCity)));
    const contact = Object.fromEntries(
        Object.entries({ respondToName, respondToEmail, respondToPhone }).filter(([, value]) => value !== undefined));
    const changed = [...Object.keys(changes), ...Object.keys(contact)];

    const offer = changed.length > 0 ? await updateOfferDirect(offerId, { ...changes, ...contact }) : current;
    return { offer: await describeStoredOffer(offer, city), changed };
}

/** The mailbox tools answer on no production server, whatever a client calls. */
async function requireMailbox(identity: McpIdentity): Promise<void> {
    await requireSuperadmin(identity);
    if (!holdsEmails()) throw new NotFoundError('This deployment sends its emails and holds none.');
    if (!isStorageConfigured()) throw new NotFoundError('This deployment has no storage for its emails. Set DO_SPACES_KEY and DO_SPACES_SECRET, or start a local setup with nix run .#dev.');
}

export async function mcpListHeldEmails(identity: McpIdentity, args: ListHeldEmailsToolArgs) {
    await requireMailbox(identity);
    const { emails, nextBefore } = await listHeldEmails(args);
    return { emails: emails.map(({ sender: _sender, ...email }) => email), nextBefore };
}

export async function mcpGetHeldEmail(identity: McpIdentity, { id }: GetHeldEmailToolArgs) {
    await requireMailbox(identity);
    const held = await getHeldEmail(id);
    if (!held) throw new NotFoundError('The mailbox has no email with this id. It holds an email for 7 days.');
    const { sender: _sender, html: _html, text: _text, ...email } = held;
    return { ...email, ...readableContent(held), url: `${env.NEXTAUTH_URL}/admin/mailbox/${id}` };
}
