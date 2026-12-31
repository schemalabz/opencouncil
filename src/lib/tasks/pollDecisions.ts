import "server-only";

import { PollDecisionsRequest, PollDecisionsResult, PollDecisionsMatch, ExtractedDecisionData } from "@/lib/apiTypes";
import { parseDecisionConventions } from "@/lib/decisionConventions";
import { renderConventionsText, conventionsGlossaryEn } from "@/lib/decisionConventionsText";
import { withDocument } from "@/lib/decisions/document";
import { isEntryWithoutDocument } from "@/lib/decisions/entry";
import { storeDecisionFacts } from "@/lib/db/decisionFacts";
import { deriveAndPersist } from "@/lib/derivation/persist";
import { rederiveMeetingsOfSubjects } from "@/lib/derivation/rederive";
import { readingStatesFacts } from "@/lib/derivation";
import { startTask } from "./tasks";
import { after } from "next/server";
import prisma from "@/lib/db/prisma";
import { Prisma, type TaskStatus } from "@prisma/client";
import * as z from "zod";
import { TAKES_PLACE_WHERE, takesPlace } from "@/lib/meetingLifecycleRules";

import { sortSubjectsByDiscussionOrder } from "@/lib/minutes/builders";

import { AWAITING_DECISIONS_MEETING_WHERE, decisionPollCandidateWhere } from "@/lib/db/decisionEligibility";
import { isCustomer } from "@/lib/cityStatus";
import { countDecisionsOwedReading, upsertDecision, deleteDecision, DECISION_ELIGIBLE_SUBJECT_WHERE } from "@/lib/db/decisions";
import { hasRight, withRight } from "@/lib/auth";
import { claimClientWorkAt, claimSharedBudget } from "@/lib/rate-limit/publicWork";
import { RATE_LIMIT_KEY_PREFIX } from "@/lib/rate-limit/limiter";
import { revalidateAfterResponse } from "@/lib/cache/afterResponse";
import { claimAlertWindow } from "@/lib/cache/alertWindow";
import { sendErrorAdminAlert } from "@/lib/discord-core";
import { getPeopleForMeeting } from "@/lib/db/people";
import { deriveWindowDays } from "./decisionWindow";
import { localCalendarDate } from "@/lib/formatters/time";
import { dayBounds } from "@/lib/dates/dayBounds";
import { applyCandidateConflictResolution, getUnresolvedCandidatesForMeeting } from "@/lib/db/decisionCandidates";
import { isRoleActiveAt, isMayorRole } from "@/lib/utils/roles";
import { shouldSkipPolling, getBackoffState, TAKES_DECISIONS_WHERE, pendingPollTaskId, takesNoDecisions, DECISION_KIND_SELECT, type BackoffTier } from "./pollDecisionsBackoff";
import { orderForPolling } from "./pollableMeetings";
import { sendPollDecisionsBatchStartedAlert, sendPollDecisionsBatchCompletedAlert } from "@/lib/discord";
import { agendaItemTitleOrName, isRecordSubject } from "@/lib/utils/subjects";
import { diavgeiaAda } from "@/lib/zod-schemas/primitives";
import { MAX_LOOKUP_ADAS } from "./startableTasks";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/lib/api/errors";
import { sendReadyDocuments } from "@/lib/documents/automatic";
import { FINISHED_TASK_STATUSES, isTaskFinished } from '@/lib/tasks/types';

/** A manual poll either starts, or finds one already running for the meeting. */
export type PollStart =
    | { status: 'started'; taskId: string }
    | { status: 'alreadyRunning'; taskId: string };

// A Server Action has no runtime types. The ADAs reach the Diavgeia client on
// the task server, so only a value in Diavgeia's own ADA form passes.
const pollOptionsSchema = z.object({
    forceExtract: z.boolean().optional(),
    lookupAdas: z.array(diavgeiaAda()).max(MAX_LOOKUP_ADAS).optional(),
}).optional();

export type PollOptions = { forceExtract?: boolean; lookupAdas?: string[] };

/**
 * The manual poll of the decisions page: the session must hold
 * `records.edit` on the meeting. A manual link starts extraction
 * automatically through this path.
 */
export async function requestPollDecisions(
    cityId: string,
    councilMeetingId: string,
    rawOptions?: PollOptions,
): Promise<PollStart> {
    // The poll is the records keeper's, as the links on the decisions page.
    // The cache-busting re-extraction (forceExtract) is billed, so it stays
    // the city admin's. The options are untrusted input: any value that is
    // not absent or false asks for the forced extraction.
    await withRight('records.edit', { cityId, councilMeetingId });
    if (rawOptions?.forceExtract) await withRight('admin', { cityId });
    const start = await startDecisionPoll(cityId, councilMeetingId, rawOptions);
    return start.status === 'started' ? { status: 'started', taskId: start.task.id } : start;
}

/**
 * Start a poll of one meeting, or report the poll that already runs. Checks
 * no rights: the caller does (requestPollDecisions for a session, the
 * start_task tool for an MCP token). The options are untrusted input.
 */
export async function startDecisionPoll(
    cityId: string,
    councilMeetingId: string,
    rawOptions?: PollOptions,
): Promise<{ status: 'started'; task: TaskStatus } | Extract<PollStart, { status: 'alreadyRunning' }>> {
    const options = pollOptionsSchema.parse(rawOptions);

    // Two polls of one meeting race on the same candidates and bill twice;
    // the running one reads anything this one would.
    const openTasks = await prisma.taskStatus.findMany({
        where: { councilMeetingId, cityId, type: 'pollDecisions', status: { in: ['pending', 'processing'] } },
        select: { id: true, status: true },
    });
    const runningId = pendingPollTaskId(openTasks);
    if (runningId) return { status: 'alreadyRunning', taskId: runningId };

    return { status: 'started', task: await pollDecisionsForMeeting(cityId, councilMeetingId, options) };
}

/**
 * Core function to poll decisions for a meeting. Used by both the admin action and the cron job.
 * Does NOT check authorization — callers are responsible for auth.
 *
 * @param options.silent - When true, suppresses the per-task "started" Discord alert (used by cron batch)
 * @param options.forceExtract - When true, skips extraction cache and reprocesses all PDFs
 * @param options.lookupAdas - Typed ΑΔΑ values the tasks server fetches outside the poll scope
 */
export async function pollDecisionsForMeeting(
    cityId: string,
    councilMeetingId: string,
    options?: { silent?: boolean; forceExtract?: boolean; lookupAdas?: string[] },
) {
    const councilMeeting = await prisma.councilMeeting.findUnique({
        where: {
            cityId_id: {
                id: councilMeetingId,
                cityId,
            },
        },
        include: {
            city: {
                select: {
                    diavgeiaUid: true,
                    timezone: true,
                },
            },
            administrativeBody: {
                select: {
                    id: true,
                    name: true,
                    type: true,
                    tier: true,
                    diavgeiaUnitIds: true,
                    decisionConventions: true,
                },
            },
            subjects: {
                select: {
                    id: true,
                    name: true,
                    agendaItemTitle: true,
                    agendaItemIndex: true,
                    agendaSectionIndex: true,
                    nonAgendaReason: true,
                    discussedIn: { select: { id: true } },
                    decision: { select: { ada: true, title: true, pdfUrl: true, extraction: true, extractorVersion: true, decisionNumber: true, enteredByOffice: true } },
                },
                where: DECISION_ELIGIBLE_SUBJECT_WHERE,
            },
            continuationOf: { select: { kind: true } },
        },
    });

    if (!councilMeeting) {
        throw new NotFoundError("Council meeting not found");
    }

    // The cron and the bulk dialog skip these meetings already; a direct call does not.
    if (!takesPlace(councilMeeting)) {
        throw new BadRequestError("The meeting did not take place (postponed or cancelled), so it has no decisions to poll");
    }
    // Here every poll arrives: the cron, the follow-ups, the admin batch and
    // the subject page.
    if (takesNoDecisions(councilMeeting)) {
        throw new BadRequestError("This meeting takes no decisions on Diavgeia");
    }

    if (!councilMeeting.city.diavgeiaUid) {
        throw new BadRequestError("City does not have a Diavgeia UID configured");
    }

    if (councilMeeting.subjects.length === 0) {
        throw new BadRequestError("No eligible subjects to poll (subjects must have agendaItemIndex or be outOfAgenda, and not be withdrawn)");
    }

    // Fetch people for name matching during extraction
    const people = await getPeopleForMeeting(cityId, councilMeeting.administrativeBody?.id ?? null, councilMeeting.dateTime);
    const peopleForRequest = people.map(p => ({ id: p.id, name: p.name }));

    // Find the city mayor for presence extraction from decision narrative
    const mayorPerson = people.find(p =>
        p.roles.some(r => isMayorRole(r) && isRoleActiveAt(r, councilMeeting.dateTime))
    );

    // The order of the subjects in the task request: each subject is keyed by its
    // first linked utterance of any status, through sortSubjectsByDiscussionOrder.
    // The minutes and the derivation key a subject by discussionOrderKeys instead,
    // which skips procedural votes, so a subject can sort differently here.
    // No derived row depends on this order: the task passes the anchors through,
    // and the derivation places them in its own order (loadDerivationInput).
    const subjectIds = councilMeeting.subjects.map(s => s.id);
    const firstUtteranceBySubject = new Map<string, number>();
    if (subjectIds.length > 0) {
        const firstUtterances = await prisma.utterance.groupBy({
            by: ['discussionSubjectId'],
            where: { discussionSubjectId: { in: subjectIds } },
            _min: { startTimestamp: true },
        });
        for (const u of firstUtterances) {
            if (u.discussionSubjectId && u._min.startTimestamp != null) {
                firstUtteranceBySubject.set(u.discussionSubjectId, u._min.startTimestamp);
            }
        }
    }
    const sortedSubjects = sortSubjectsByDiscussionOrder(councilMeeting.subjects, firstUtteranceBySubject);

    // Window from the city's measured publication lags; the declared session
    // date does the precise work, the window only has to be wide enough.
    const lagRows = await prisma.decision.findMany({
        where: { publishDate: { not: null }, subject: { cityId } },
        select: { publishDate: true, subject: { select: { councilMeeting: { select: { dateTime: true } } } } },
    });
    const windowDays = deriveWindowDays(lagRows.map(r =>
        (r.publishDate!.getTime() - r.subject.councilMeeting.dateTime.getTime()) / 86_400_000));
    const cityTz = councilMeeting.city.timezone;
    const windowFromDate = localCalendarDate(councilMeeting.dateTime, cityTz);
    const windowToDate = localCalendarDate(new Date(councilMeeting.dateTime.getTime() + windowDays * 86400_000), cityTz);

    // Everything the city has already read whose publishDate falls in this
    // window — mostly neighbouring meetings' decisions, which is the point —
    // plus this meeting's own open candidates. The window misses those whose
    // issue date precedes the meeting or whose publication came late; the task
    // fetches them by their ΑΔΑ. The window names days in the city's zone.
    const ownOpen = { councilMeetingId, decisionId: null, dismissedAt: null };
    const known = await prisma.decisionCandidate.findMany({
        where: {
            cityId,
            OR: [
                { publishDate: { gte: dayBounds(windowFromDate, cityTz).start, lte: dayBounds(windowToDate, cityTz).end } },
                ownOpen,
            ],
        },
        select: { ada: true, meetingDate: true, readStatus: true, councilMeetingId: true, decisionId: true, dismissedAt: true, decisionNumber: true },
    });

    // The extractor is told the body's conventions as sentences; the glossary lives in messages/en/admin.json.
    const conventions = parseDecisionConventions(councilMeeting.administrativeBody?.decisionConventions);
    const conventionsText = conventions
        ? renderConventionsText(conventions, conventionsGlossaryEn)
        : null;
    // No conventions record, no extraction: the poll only links the body's
    // decisions. A page read without the hints keeps that reading, because the
    // hints are part of the task's cache key. A page left unread has no usable
    // reading, so the first poll after a person records the conventions reads it.
    const extract = conventionsText !== null;

    const body: Omit<PollDecisionsRequest, 'callbackUrl'> = {
        // City-local: documents print local dates, and the partition compares
        // against this value. The UTC date is the previous day for meetings
        // stored at local midnight.
        meetingDate: localCalendarDate(councilMeeting.dateTime, cityTz),
        diavgeiaUid: councilMeeting.city.diavgeiaUid,
        diavgeiaUnitIds: councilMeeting.administrativeBody?.diavgeiaUnitIds.length
            ? councilMeeting.administrativeBody.diavgeiaUnitIds
            : undefined,
        administrativeBodyName: councilMeeting.administrativeBody?.name ?? null,
        conventionsText: conventionsText ?? undefined,
        extract,
        mayorId: mayorPerson?.id,
        forceExtract: options?.forceExtract || undefined,
        people: peopleForRequest,
        window: { fromDate: windowFromDate, toDate: windowToDate },
        knownDecisions: known.map(k => ({
            ada: k.ada,
            meetingDate: k.meetingDate ? k.meetingDate.toISOString().split('T')[0] : null,
            readStatus: k.readStatus,
            ...(k.councilMeetingId === councilMeetingId && !k.decisionId && !k.dismissedAt ? { own: true } : {}),
            // Tasks does not read a known document again, so it gets the number here.
            ...(k.decisionNumber ? { decisionNumber: k.decisionNumber } : {}),
        })),
        lookupAdas: options?.lookupAdas?.length ? options.lookupAdas : undefined,
        subjects: sortedSubjects.map(s => ({
            subjectId: s.id,
            name: agendaItemTitleOrName(s),
            agendaItemIndex: s.agendaItemIndex,
            nonAgendaReason: s.nonAgendaReason,
            // The number the office entered from its Draft Minutes, for an item whose
            // document is not linked yet: a document of the meeting with that number
            // is the item's document, with no title match (issue 1029).
            ...(isEntryWithoutDocument(s.decision) && s.decision?.decisionNumber ? { enteredDecisionNumber: s.decision.decisionNumber } : {}),
            // A decision with no ΑΔΑ is an uploaded or external PDF: it has
            // no Diavgeia record, but extraction reads it by its URL.
            // A decision the office entered with no document yet is no document to
            // read: the poll looks for one as for a subject with no decision.
            ...(s.decision?.pdfUrl ? {
                existingDecision: {
                    ...(s.decision.ada ? { ada: s.decision.ada } : {}),
                    decisionTitle: s.decision.title ?? '',
                    pdfUrl: s.decision.pdfUrl,
                    // Linked but without a usable reading — never read, read before v4,
                    // or reset — or a forced run, which reprocesses every linked document.
                    needsExtraction: !readingStatesFacts(s.decision) || !!options?.forceExtract,
                },
            } : {}),
        })),
    };

    return startTask('pollDecisions', body, councilMeetingId, cityId, { silent: options?.silent });
}

/** The candidates of the decision-polling cron: see decisionPollCandidateWhere. */
export async function findDecisionPollCandidates() {
    return prisma.councilMeeting.findMany({
        where: decisionPollCandidateWhere(),
        select: {
            id: true,
            cityId: true,
        },
        orderBy: { dateTime: 'desc' },
        take: 200, // Fetch extra candidates since many may be skipped by backoff
    });

}

/**
 * Polls decisions for recent meetings across the supported cities with Diavgeia configured.
 * Called by the cron endpoint. Finds meetings in the pollable date window
 * (see getPollableMeetingDateRange) that still have subjects without a linked
 * decision, or with a linked decision that was not read, and dispatches
 * pollDecisions tasks for them.
 *
 * Uses progressive backoff based on time elapsed since the first poll for each
 * meeting (derived from TaskStatus records). This avoids endlessly polling meetings
 * whose subjects may never have decisions on Diavgeia. After MAX_POLLING_DAYS,
 * automatic polling stops — users can still trigger manual fetches from the
 * subject page.
 *
 * Limits to 10 dispatched tasks per invocation.
 */
export async function pollDecisionsForRecentMeetings() {
    const meetings = await findDecisionPollCandidates();

    if (meetings.length === 0) {
        return { meetingsProcessed: 0, results: [] };
    }

    // Batch-fetch polling history for all candidate meetings: succeeded polls
    // drive backoff, attempts of any status drive dispatch order.
    const meetingIds = meetings.map(m => m.id);
    const [pollHistory, attemptHistory] = await Promise.all([
        prisma.taskStatus.groupBy({
            by: ['councilMeetingId', 'cityId'],
            where: {
                councilMeetingId: { in: meetingIds },
                type: 'pollDecisions',
                status: 'succeeded',
            },
            _count: true,
            _min: { createdAt: true },
            _max: { createdAt: true },
        }),
        prisma.taskStatus.groupBy({
            by: ['councilMeetingId', 'cityId'],
            where: {
                councilMeetingId: { in: meetingIds },
                type: 'pollDecisions',
            },
            _max: { createdAt: true },
        }),
    ]);

    const historyByMeeting = new Map(
        pollHistory.map(h => [
            `${h.cityId}:${h.councilMeetingId}`,
            { firstPollAt: h._min.createdAt, lastPollAt: h._max.createdAt },
        ])
    );
    const lastAttemptByMeeting = new Map(
        attemptHistory.map(h => [`${h.cityId}:${h.councilMeetingId}`, h._max.createdAt])
    );

    const orderedMeetings = orderForPolling(meetings.map(m => {
        const key = `${m.cityId}:${m.id}`;
        const history = historyByMeeting.get(key);
        return {
            ...m,
            firstPollAt: history?.firstPollAt ?? null,
            lastPollAt: history?.lastPollAt ?? null,
            lastAttemptAt: lastAttemptByMeeting.get(key) ?? null,
        };
    }));

    const results: Array<{ cityId: string; meetingId: string; status: string }> = [];
    let dispatched = 0;
    let skipped = 0;
    const dispatchedMeetings: Array<{ cityId: string; meetingId: string }> = [];
    const dispatchErrors: Array<{ cityId: string; meetingId: string; error: string }> = [];

    for (const meeting of orderedMeetings) {
        if (dispatched >= 10) break;

        const skipReason = shouldSkipPolling(meeting.firstPollAt, meeting.lastPollAt);
        if (skipReason) {
            results.push({ cityId: meeting.cityId, meetingId: meeting.id, status: `skipped: ${skipReason}` });
            skipped++;
            continue;
        }

        try {
            await pollDecisionsForMeeting(
                meeting.cityId,
                meeting.id,
                { silent: true },
            );

            dispatched++;
            dispatchedMeetings.push({ cityId: meeting.cityId, meetingId: meeting.id });
            results.push({ cityId: meeting.cityId, meetingId: meeting.id, status: 'started' });
        } catch (error) {
            console.error(`Failed to poll decisions for meeting ${meeting.cityId}/${meeting.id}:`, error);
            const errorMsg = (error as Error).message;
            dispatchErrors.push({ cityId: meeting.cityId, meetingId: meeting.id, error: errorMsg });
            results.push({ cityId: meeting.cityId, meetingId: meeting.id, status: `error: ${errorMsg}` });
        }
    }

    // Send a single batch started alert instead of per-task alerts.
    // .catch() ensures failures are logged — this is the sole observability path
    // for pollDecisions (discordAlertMode: 'none' suppresses all generic alerts).
    if (dispatched > 0 || dispatchErrors.length > 0) {
        sendPollDecisionsBatchStartedAlert({
            dispatchedCount: dispatched,
            skippedCount: skipped,
            meetings: dispatchedMeetings,
            errors: dispatchErrors,
        }).catch(err => console.error('Failed to send pollDecisions batch started alert:', err));
    }

    return { meetingsProcessed: dispatched, results };
}

export type SubjectPollStart =
    | { status: 'requested' | 'already_running'; taskId: string; cityId: string; meetingId: string }
    /**
     * No poll started. Here: the subject can start no poll, the caller may
     * not see the subject, the client is past its cap, or the budget of the
     * day is spent. In the Server Action in front
     * (src/lib/actions/decisions.ts): the caller is a program. The value does
     * not say which, so a caller cannot tell a subject that it may not see
     * from one that can start no poll.
     */
    | { status: 'refused' };

/** Why a subject can start no poll. Each reason has its own alert window. */
type NoPollReason = 'no-subject' | 'not-eligible' | 'takes-no-decisions' | 'did-not-take-place' | 'no-diavgeia-uid';

const NO_POLL_ALERT_WINDOW_S = 60 * 60;

/**
 * The refusal of a subject that can start no poll. Anyone can send a subject
 * id, so the alert comes once in a window for each reason and not once for
 * each request. The log keeps every request. `subjectId` is null for an id
 * that names no subject: the caller chose that text, so it goes neither into
 * the channel of the team nor into the log.
 */
async function refuseNoPoll(reason: NoPollReason, subjectId: string | null, detail: string): Promise<SubjectPollStart> {
    console.warn(`[pollDecisions] No poll for subject ${subjectId ?? '(an id of no subject)'}: ${detail}`);
    // As for a thrown Server Action (onRequestError): a local run keeps out of the team channel.
    if (process.env.NODE_ENV === 'development') return { status: 'refused' };
    if (await claimAlertWindow(`${RATE_LIMIT_KEY_PREFIX}:alert:decision-poll:${reason}`, NO_POLL_ALERT_WINDOW_S)) {
        sendErrorAdminAlert({
            category: 'infra',
            source: 'Decision poll of a subject',
            error: `${detail}. A request of the "fetch decision" button named a subject that can start no poll, ` +
                `and got a refusal. Further requests for this reason are not reported for an hour.`,
            context: { ...(subjectId && { subjectId }), reason },
        }).catch(err => console.error('Failed to send the alert of a subject that can start no poll:', err));
    }
    return { status: 'refused' };
}

/**
 * Request a decision poll for the meeting of a single subject, for a reader
 * of the subject page. It needs no session, and a poll is a job on the task
 * server, so these bound it: the caller must be able to see the subject,
 * one meeting runs one poll at a time, and a poll that a reader starts
 * counts against the cap of the client and against a budget per day that
 * readers share. The scheduled polls and the polls of the admin pages do
 * not come through here, so they count against neither.
 *
 * `client` is the client of the request, as clientIp names it. Null when the
 * request did not pass the edge of App Platform: the cap of the client is
 * then not applied.
 *
 * A refusal is a value and not a throw: every error a Server Action throws
 * alerts the team. A subject that can start no poll is a refusal too: no such
 * subject, a subject that is not eligible, a meeting that takes no decisions
 * or did not take place, a municipality with no Diavgeia id. The page offers
 * the button for none of them (`canPoll` in subject.tsx). A refusal means
 * that the page and this function disagree, or that a program sent the id.
 * Either way the team gets one alert in a window for each reason.
 */
export async function requestPollDecisionForSubject(subjectId: string, client: string | null): Promise<SubjectPollStart> {
    const subject = await prisma.subject.findUnique({
        where: { id: subjectId },
        select: {
            id: true,
            name: true,
            agendaItemIndex: true,
            nonAgendaReason: true,
            withdrawn: true,
            noDecision: true,
            cityId: true,
            councilMeetingId: true,
            councilMeeting: {
                select: { ...DECISION_KIND_SELECT, released: true, scheduleStatus: true, city: { select: { diavgeiaUid: true } } },
            },
        },
    });

    // isRecordSubject is the in-memory twin of DECISION_ELIGIBLE_SUBJECT_WHERE,
    // which the meeting poll this dispatches to runs. Asking the same question
    // here is what keeps the button from offering a poll that then refuses the
    // subject: an out-of-agenda item carries no agendaItemIndex.
    if (!subject) return refuseNoPoll('no-subject', null, 'No subject has this id');
    if (!isRecordSubject(subject) || subject.withdrawn || subject.noDecision) {
        return refuseNoPoll(
            'not-eligible',
            subject.id,
            `Subject not eligible for decisions (agendaItemIndex=${subject.agendaItemIndex ?? 'null'}, ` +
            `nonAgendaReason=${subject.nonAgendaReason ?? 'null'}, withdrawn=${subject.withdrawn}, noDecision=${subject.noDecision})`,
        );
    }
    if (takesNoDecisions(subject.councilMeeting)) {
        return refuseNoPoll('takes-no-decisions', subject.id, 'This meeting takes no decisions on Diavgeia');
    }

    // What the poll itself refuses (pollDecisionsForMeeting), asked before
    // the budget below: a click that can start nothing must not use it up.
    if (!takesPlace(subject.councilMeeting)) {
        return refuseNoPoll(
            'did-not-take-place',
            subject.id,
            "The meeting did not take place (postponed or cancelled), so it has no decisions to poll",
        );
    }
    if (!subject.councilMeeting.city.diavgeiaUid) {
        return refuseNoPoll('no-diavgeia-uid', subject.id, "City does not have a Diavgeia UID configured");
    }

    // The page of an unreleased meeting opens to a holder of `drafts.read` only.
    // Anyone can send a subject id, so the rule of the page is checked here.
    if (!subject.councilMeeting.released && !(await hasRight('drafts.read', { cityId: subject.cityId, councilMeetingId: subject.councilMeetingId }))) {
        return { status: 'refused' };
    }

    // One poll per meeting at a time. Bounded by the task's own lifecycle rather
    // than by a clock: a Diavgeia scan plus PDF extraction routinely outlives a
    // five-minute window, and a second run for the same meeting duplicates every
    // fetch and every extraction.
    const recentTask = await prisma.taskStatus.findFirst({
        where: {
            councilMeetingId: subject.councilMeetingId,
            cityId: subject.cityId,
            type: 'pollDecisions',
            status: { notIn: FINISHED_TASK_STATUSES },
        },
    });

    if (recentTask) {
        return {
            status: 'already_running',
            taskId: recentTask.id,
            cityId: subject.cityId,
            meetingId: subject.councilMeetingId,
        };
    }

    // Counted only here, where a job starts: a click that joins the running
    // poll above costs nothing. The client first, so that a client past its
    // cap does not use up the budget that readers share.
    if (!(await claimClientWorkAt('decision-poll', client)).ok) {
        return { status: 'refused' };
    }
    if (!(await claimSharedBudget('decision-poll')).ok) {
        return { status: 'refused' };
    }

    const task = await pollDecisionsForMeeting(
        subject.cityId,
        subject.councilMeetingId,
    );

    return {
        status: 'requested',
        taskId: task.id,
        cityId: subject.cityId,
        meetingId: subject.councilMeetingId,
    };
}

/**
 * Returns polling history and current backoff state for a specific meeting.
 * Used by the meeting decisions page to show polling status. A city that is not
 * supported has no backoff state: the cron does not poll it (CUSTOMER_CITY_WHERE),
 * so its meetings show their manual polls and no next automatic poll.
 */
export async function getPollingHistoryForMeeting(
    cityId: string,
    councilMeetingId: string
): Promise<{
    totalPolls: number;
    firstPollAt: string | null;
    lastPollAt: string | null;
    currentTier: BackoffTier | null;
    currentTierLabel: string | null;
    nextPollEligible: string | null;
    pendingTaskId: string | null;
}> {
    const openTasks = await prisma.taskStatus.findMany({
        where: { councilMeetingId, cityId, type: 'pollDecisions', status: { in: ['pending', 'processing'] } },
        select: { id: true, status: true },
        orderBy: { createdAt: 'desc' },
    });
    const pendingTaskId = pendingPollTaskId(openTasks);

    const history = await prisma.taskStatus.aggregate({
        where: {
            councilMeetingId,
            cityId,
            type: 'pollDecisions',
            status: 'succeeded',
        },
        _count: true,
        _min: { createdAt: true },
        _max: { createdAt: true },
    });

    const totalPolls = history._count;
    const firstPollAt = history._min.createdAt;
    const lastPollAt = history._max.createdAt;

    if (totalPolls === 0 || !firstPollAt || !lastPollAt) {
        return {
            totalPolls: 0,
            firstPollAt: null,
            lastPollAt: null,
            currentTier: null,
            currentTierLabel: null,
            nextPollEligible: null,
            pendingTaskId,
        };
    }

    const city = await prisma.city.findUnique({ where: { id: cityId }, select: { status: true } });
    if (!city || !isCustomer(city.status)) {
        return {
            totalPolls,
            firstPollAt: firstPollAt.toISOString(),
            lastPollAt: lastPollAt.toISOString(),
            currentTier: null,
            currentTierLabel: 'No automatic polls: the city is not supported',
            nextPollEligible: null,
            pendingTaskId,
        };
    }

    const { currentTier, currentTierLabel, nextPollEligible } = getBackoffState(firstPollAt, lastPollAt);

    return {
        totalPolls,
        firstPollAt: firstPollAt.toISOString(),
        lastPollAt: lastPollAt.toISOString(),
        currentTier,
        currentTierLabel,
        nextPollEligible,
        pendingTaskId,
    };
}

/**
 * Returns the timestamp of the last successful pollDecisions task for a meeting.
 * Used to show "last searched" time on the subject page.
 */
export async function getLastPollTimeForMeeting(
    meetingId: string,
    cityId: string
): Promise<string | null> {
    const lastTask = await prisma.taskStatus.findFirst({
        where: {
            councilMeetingId: meetingId,
            cityId,
            type: 'pollDecisions',
            status: 'succeeded',
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
    });
    return lastTask?.createdAt.toISOString() ?? null;
}

export async function resolveCandidateConflict(
    candidateId: string,
    resolution: 'reassign' | 'dismiss',
) {
    const candidate = await prisma.decisionCandidate.findUnique({
        where: { id: candidateId },
        select: { cityId: true, councilMeetingId: true, ada: true },
    });
    if (!candidate) {
        throw new Error('Candidate not found');
    }
    // A candidate of no meeting is the city's: `records.edit` on the city resolves it.
    await withRight('records.edit', candidate.councilMeetingId
        ? { cityId: candidate.cityId, councilMeetingId: candidate.councilMeetingId }
        : { cityId: candidate.cityId });
    if (resolution === 'reassign') {
        // The move deletes the decision that holds the ADA, with the derived
        // facts of its subject. That subject may sit on a meeting of another
        // body of the city, so the resolver needs the right there too.
        const holding = await prisma.decision.findUnique({
            where: { ada: candidate.ada },
            select: { subject: { select: { cityId: true, councilMeetingId: true } } },
        });
        if (holding) await withRight('records.edit', holding.subject);
    }
    const outcome = await applyCandidateConflictResolution(candidateId, resolution);
    // The public pages show the decision, never the claim: only a move changes them.
    if (outcome === 'reassigned') revalidateAfterResponse({ tags: [`city:${candidate.cityId}:meetings`] });
    return outcome;
}

/** Per-meeting entry in the batch completion summary. */
export interface PollDecisionsMeetingResult {
    cityId: string;
    meetingId: string;
    matches: number;
    reassignments: number;
    /** Claims recorded on a candidate for a person to decide. A dropped claim is only in the server log. */
    conflicts: number;
    extractions: number;
    /** Session candidates left without a subject after this run — the admin triage pile. */
    unplaced: number;
    /** Unplaced candidates that carry a resolver suggestion — one click confirms them. */
    suggested: number;
    /** Subjects the resolver looked at and left without a decision. */
    unmatchedSubjects: number;
    /** Documents the reader could not use: unreadable + missing meeting date. */
    readIssues: number;
    /** Linked decisions that this run should have read, and did not: the download or the reader failed. */
    unread: number;
    status: 'succeeded' | 'failed';
    error?: string;
}

/** Max characters for an individual error line in batch Discord summaries. */
const ERROR_PREVIEW_LENGTH = 200;

/**
 * Radius (ms) for grouping pollDecisions tasks into a batch.
 * Tasks created within ±BATCH_WINDOW_MS of each other are considered siblings.
 *
 * Must be less than half the cron interval to avoid grouping tasks from
 * consecutive runs into the same batch. Current cron interval: 10 minutes.
 */
const BATCH_WINDOW_MS = 2 * 60 * 1000;

/**
 * After a pollDecisions task reaches a terminal state, check whether all sibling
 * tasks in the same batch window have also finished. If so, aggregate results
 * and send a single batch completion alert.
 *
 * Called via taskTerminalHooks in handleTaskUpdate — runs AFTER the task's DB
 * status is settled, so all statuses read from DB are correct.
 *
 * NOTE: Tasks that fail during startTask() (backend API errors) are set to
 * 'failed' directly without a callback, so handleTaskUpdate and this hook are
 * never invoked for them. A task with an accepted cancel is the exception: it
 * ends as cancelled, and startTask() runs this hook. Partial dispatch failures
 * self-heal (surviving tasks trigger this hook and find failed siblings via the
 * time-window query). A complete dispatch failure produces only a batch started
 * alert — no completed alert fires, since the started alert already shows the
 * dispatch errors.
 */
export async function checkBatchCompletionAndAlert(
    _taskId: string,
    taskCreatedAt: Date,
) {
    const windowStart = new Date(taskCreatedAt.getTime() - BATCH_WINDOW_MS);
    const windowEnd = new Date(taskCreatedAt.getTime() + BATCH_WINDOW_MS);

    // Find all pollDecisions tasks in the time window
    const siblingTasks = await prisma.taskStatus.findMany({
        where: {
            type: 'pollDecisions',
            createdAt: { gte: windowStart, lte: windowEnd },
        },
        select: {
            id: true,
            status: true,
            cityId: true,
            councilMeetingId: true,
            responseBody: true,
            failureReason: true,
        },
    });

    // Check if all siblings are in terminal state.
    // Note: if two tasks complete nearly simultaneously, both may see allTerminal=true
    // and send a duplicate alert. This is a benign race — Discord duplicates are
    // preferable to missing alerts, and the window is very small in practice.
    const allTerminal = siblingTasks.every(t => isTaskFinished(t.status));
    if (!allTerminal) {
        return; // Not all done yet — a later completion will trigger the summary
    }

    // Aggregate results — all tasks read uniformly from DB.
    let totalMatches = 0;
    let totalReassignments = 0;
    let totalConflicts = 0;
    let totalExtractions = 0;
    let totalUnplaced = 0;
    let totalSuggested = 0;
    let totalUnmatchedSubjects = 0;
    let totalReadIssues = 0;
    let totalUnread = 0;
    let succeededCount = 0;
    let failedCount = 0;
    const meetingBreakdown: PollDecisionsMeetingResult[] = [];

    for (const sibling of siblingTasks) {
        const cityId = sibling.cityId;
        const meetingId = sibling.councilMeetingId ?? 'unknown';

        if (sibling.status === 'cancelled') continue;

        if (sibling.status === 'failed') {
            failedCount++;
            meetingBreakdown.push({
                cityId,
                meetingId,
                matches: 0,
                reassignments: 0,
                conflicts: 0,
                extractions: 0,
                unplaced: 0,
                suggested: 0,
                unmatchedSubjects: 0,
                readIssues: 0,
                unread: 0,
                status: 'failed',
                error: sibling.failureReason?.substring(0, ERROR_PREVIEW_LENGTH) ?? undefined,
            });
            continue;
        }

        succeededCount++;

        // Parse responseBody for result counts. Prefer _processedCounts (enriched
        // after processing) for accurate post-processing numbers; fall back to raw
        // server response counts for older tasks or edge cases.
        let matches = 0;
        let reassignments = 0;
        let conflicts = 0;
        let extractions = 0;
        let unplaced = 0;
        let suggested = 0;
        let unmatchedSubjects = 0;
        let readIssues = 0;
        let unread = 0;
        if (sibling.responseBody) {
            try {
                const parsed = JSON.parse(sibling.responseBody);
                if (parsed._processedCounts) {
                    matches = parsed._processedCounts.matches ?? 0;
                    reassignments = parsed._processedCounts.reassignments ?? 0;
                    conflicts = parsed._processedCounts.conflicts ?? 0;
                    extractions = parsed._processedCounts.extractions ?? 0;
                    unplaced = parsed._processedCounts.unplaced ?? 0;
                    suggested = parsed._processedCounts.suggested ?? 0;
                    unmatchedSubjects = parsed._processedCounts.unmatchedSubjects ?? 0;
                    readIssues = parsed._processedCounts.readIssues ?? 0;
                    unread = parsed._processedCounts.unread ?? 0;
                } else {
                    matches = Array.isArray(parsed.matches) ? parsed.matches.length : 0;
                    reassignments = Array.isArray(parsed.reassignments) ? parsed.reassignments.length : 0;
                }
            } catch { /* ignore parse errors */ }
        }
        totalMatches += matches;
        totalReassignments += reassignments;
        totalConflicts += conflicts;
        totalExtractions += extractions;
        totalUnplaced += unplaced;
        totalSuggested += suggested;
        totalUnmatchedSubjects += unmatchedSubjects;
        totalReadIssues += readIssues;
        totalUnread += unread;
        meetingBreakdown.push({
            cityId,
            meetingId,
            matches,
            reassignments,
            conflicts,
            extractions,
            unplaced,
            suggested,
            unmatchedSubjects,
            readIssues,
            unread,
            status: 'succeeded',
        });
    }

    if (meetingBreakdown.length === 0) return; // Every task of the batch was cancelled

    sendPollDecisionsBatchCompletedAlert({
        succeededCount,
        failedCount,
        totalMatches,
        totalReassignments,
        totalConflicts,
        totalExtractions,
        totalUnplaced,
        totalSuggested,
        totalUnmatchedSubjects,
        totalReadIssues,
        totalUnread,
        meetingBreakdown,
    }).catch(err => console.error('Failed to send pollDecisions batch completed alert:', err));
}

/**
 * Record a conflicting match proposal on the ADA's candidate row.
 *
 * A proposal is evidence and must not vanish (before this rule, an existing
 * row swallowed it via `update: {}` — the "N conflicts" alert then pointed at
 * nothing). The candidate's own declared session decides:
 *
 * - The document declares the polled meeting's session, or was never read →
 *   record the proposal. On the holder's backing row this is a counter-proposal;
 *   the assignment (decisionId) is not touched.
 * - The document declares a different session → the claim contradicts the
 *   document itself: drop it.
 *
 * Only a dismissal (`dismissedAt`) freezes the row: a claim on it is dropped
 * too. The rejection of a claim on a row with a `decisionId` does not set it,
 * so a later poll can record that claim again. A dropped claim leaves nothing
 * for a person to do, so the caller logs it and does not count it as a conflict.
 */
async function recordConflictClaim(
    tx: Prisma.TransactionClient,
    cityId: string,
    councilMeetingId: string,
    polledLocalDate: string,
    match: PollDecisionsMatch,
): Promise<'recorded' | 'dropped'> {
    const ada = match.ada!;
    const proposal = {
        subjectId: match.subjectId,
        confidence: match.matchConfidence,
        reasoning: match.reasoning ?? null,
    };
    const existing = await tx.decisionCandidate.findUnique({
        where: { cityId_ada: { cityId, ada } },
        select: { meetingDate: true, readStatus: true, dismissedAt: true },
    });
    if (!existing) {
        await tx.decisionCandidate.create({
            data: {
                cityId,
                ada,
                title: match.decisionTitle ?? null,
                pdfUrl: match.pdfUrl,
                publishDate: match.publishDate ? new Date(match.publishDate) : null,
                protocolNumber: match.protocolNumber ?? null,
                readStatus: 'unread',
                councilMeetingId,
                ...proposal,
            },
        });
        return 'recorded';
    }
    if (existing.dismissedAt) return 'dropped';
    const declaresPolledSession = existing.readStatus === 'unread'
        || existing.meetingDate === null
        || polledLocalDate === ''
        || existing.meetingDate.toISOString().slice(0, 10) === polledLocalDate;
    if (!declaresPolledSession) return 'dropped';
    await tx.decisionCandidate.update({
        where: { cityId_ada: { cityId, ada } },
        data: proposal,
    });
    return 'recorded';
}

export async function handlePollDecisionsResult(taskId: string, result: PollDecisionsResult) {
    const task = await prisma.taskStatus.findUnique({
        where: { id: taskId },
    });

    if (!task) {
        throw new Error("Task not found");
    }

    const requestBody = JSON.parse(task.requestBody) as PollDecisionsRequest;
    const mayorId = requestBody.mayorId;

    // A person typed these ΑΔΑ values from this meeting's page: that request,
    // not the document's own reading, places them in this meeting's pool.
    const typedAdas = new Set(requestBody.lookupAdas ?? []);

    let reassignmentCount = 0;
    let processedCount = 0;
    let conflictCount = 0;
    // Other meetings this poll newly placed decisions on — polled once it is done.
    const meetingsWithNewCandidates = new Set<string>();
    // Entered items whose number a reading filled: the number can move the item, and its votes follow its place.
    const renumberedEntries: { subjectId: string; councilMeetingId: string }[] = [];

    // Collect all subjectIds from matches for validation
    const allSubjectIds = result.matches.map(m => m.subjectId);

    const validSubjectIds = await prisma.subject.findMany({
        where: {
            id: { in: allSubjectIds },
            cityId: task.cityId,
            councilMeetingId: task.councilMeetingId,
        },
        select: { id: true },
    });
    const validSubjectIdSet = new Set(validSubjectIds.map(s => s.id));

    if (result.reassignments?.length) {
        // The pipeline no longer moves confirmed links (issue #617). An older
        // tasks version proposed these; surface them and do nothing — a
        // Decision is only ever deleted by an admin.
        for (const r of result.reassignments) {
            console.warn(`Ignoring pipeline reassignment proposal for ${r.ada}: ${r.fromSubjectId} → ${r.toSubjectId} (${r.reason})`);
        }
    }

    const polledMeeting = await prisma.councilMeeting.findUnique({
        where: { cityId_id: { id: task.councilMeetingId, cityId: task.cityId } },
        select: { dateTime: true, administrativeBodyId: true, city: { select: { timezone: true } } },
    });
    // The date the polled meeting's documents print — the conflict evidence
    // rule compares candidates' declared sessions against it.
    const polledLocalDate = polledMeeting
        ? localCalendarDate(polledMeeting.dateTime, polledMeeting.city.timezone)
        : '';

    await prisma.$transaction(async (tx) => {
        // Step 1: Detect ADA conflicts — find ADAs that already exist on other subjects
        const matchAdas = result.matches.map(m => m.ada).filter((ada): ada is string => ada != null);
        const existingDecisions = matchAdas.length > 0
            ? await tx.decision.findMany({ where: { ada: { in: matchAdas } }, select: { ada: true, subjectId: true } })
            : [];
        const adaToExistingSubject = new Map(existingDecisions.map(d => [d.ada!, d.subjectId]));

        // Step 2: Upsert new matches, recording conflicts
        for (const match of result.matches) {
            // Skip any subjectIds that don't belong to this meeting
            if (!validSubjectIdSet.has(match.subjectId)) {
                console.warn(`Poll decisions: skipping invalid subjectId ${match.subjectId} for task ${taskId}`);
                continue;
            }

            // Check for ADA conflict: ADA exists on a different subject and isn't being reassigned
            if (match.ada) {
                const existingSubjectId = adaToExistingSubject.get(match.ada);
                if (existingSubjectId && existingSubjectId !== match.subjectId) {
                    // Record the conflicting proposal on the candidate; skip the upsert.
                    // The join to the holding Decision is what surfaces the
                    // conflict in the admin views.
                    const outcome = await recordConflictClaim(tx, task.cityId, task.councilMeetingId, polledLocalDate, match);
                    if (outcome === 'recorded') conflictCount++;
                    console.log(`ADA conflict (${outcome}): ${match.ada} already belongs to subject ${existingSubjectId}, claimed by subject ${match.subjectId}`);
                    continue;
                }
            }

            // A match that changes a subject's ADA leaves the previous
            // document's candidate back-linked to the decision. The unique
            // decisionId constraint would then reject the new document's
            // back-link in Step 3 and abort the whole poll. Release the stale
            // link first; the old document returns to the unplaced queue.
            if (match.ada) {
                await tx.decisionCandidate.updateMany({
                    where: {
                        cityId: task.cityId,
                        ada: { not: match.ada },
                        decision: { subjectId: match.subjectId },
                    },
                    data: { decisionId: null },
                });
            }

            // The savepoint lets the fallback below run queries after a unique
            // violation — without it Postgres aborts the whole transaction and
            // every other match and candidate of this poll would roll back.
            await tx.$executeRaw`SAVEPOINT match_upsert`;
            try {
                await tx.decision.upsert({
                    where: { subjectId: match.subjectId },
                    create: {
                        subjectId: match.subjectId,
                        pdfUrl: match.pdfUrl,
                        protocolNumber: match.protocolNumber ?? null,
                        ada: match.ada ?? null,
                        title: match.decisionTitle ?? null,
                        publishDate: match.publishDate ? new Date(match.publishDate) : null,
                        taskId,
                    },
                    update: {
                        pdfUrl: match.pdfUrl,
                        protocolNumber: match.protocolNumber ?? null,
                        ada: match.ada ?? null,
                        title: match.decisionTitle ?? null,
                        publishDate: match.publishDate ? new Date(match.publishDate) : null,
                    },
                });
                await tx.$executeRaw`RELEASE SAVEPOINT match_upsert`;
            } catch (e) {
                // Concurrent poll race: another transaction committed a decision with the same
                // ADA between our conflict check and this upsert. Fall back to recording a claim.
                if (match.ada && (e as { code?: string })?.code === 'P2002') {
                    await tx.$executeRaw`ROLLBACK TO SAVEPOINT match_upsert`;
                    const outcome = await recordConflictClaim(tx, task.cityId, task.councilMeetingId, polledLocalDate, match);
                    if (outcome === 'recorded') conflictCount++;
                    console.log(`ADA conflict (concurrent, ${outcome}): ${match.ada} claimed by subject ${match.subjectId}`);
                    continue;
                }
                throw e;
            }

            processedCount++;

            // Track this ADA so later matches in the same batch see it as taken
            if (match.ada) {
                adaToExistingSubject.set(match.ada, match.subjectId);
            }
        }

        // Step 3: DecisionCandidate — persist every decision read in the window
        // (issue #617). Rows survive promotion; deleting the Decision reverts.
        if (result.decisions?.length) {
            // Prefetched for the orphan heal below.
            const storedRows = await tx.decisionCandidate.findMany({
                where: { cityId: task.cityId, ada: { in: result.decisions.map(d => d.ada) } },
                select: { ada: true, meetingDate: true, councilMeetingId: true, dismissedAt: true },
            });
            const storedByAda = new Map(storedRows.map(c => [c.ada, c]));
            // One city-wide meeting list resolves every declared date below.
            // localCalendarDate converts the UTC-stored instant to the city's
            // calendar date — the timezone conversion is load-bearing: without
            // it, midnight-stored meetings would shift a day.
            const cityMeetings = polledMeeting ? (await tx.councilMeeting.findMany({
                // A decision never belongs to a meeting that did not take place,
                // or to one that takes no decisions (a secondary body's among
                // them, #829). Such a meeting must neither receive a decision
                // nor block an otherwise unambiguous heal.
                where: { cityId: task.cityId, ...TAKES_PLACE_WHERE, ...TAKES_DECISIONS_WHERE },
                select: { id: true, dateTime: true, administrativeBodyId: true },
                orderBy: { dateTime: 'asc' },
            })).map(m => ({
                id: m.id, administrativeBodyId: m.administrativeBodyId,
                localDate: localCalendarDate(m.dateTime, polledMeeting.city.timezone),
            })) : [];
            for (const d of result.decisions) {
                const stored = storedByAda.get(d.ada);
                const freshRead = !d.fromKnown && d.readStatus !== 'unread';
                const promoted = await tx.decision.findUnique({
                    where: { ada: d.ada },
                    select: { id: true, subjectId: true, enteredByOffice: true, decisionNumber: true, decisionNumberSetByOffice: true, subject: { select: { councilMeetingId: true } } },
                });
                // Resolve the declared session to one of our meetings (same body).
                let councilMeetingId: string | null = null;
                if (freshRead && d.meetingDate && polledMeeting?.administrativeBodyId) {
                    councilMeetingId = cityMeetings.find(m =>
                        m.administrativeBodyId === polledMeeting.administrativeBodyId
                        && m.localDate === d.meetingDate!.slice(0, 10))?.id ?? null;
                }
                // Orphan heal, for echoes only. knownDecisions is city-wide, so
                // this poll can carry another body's orphan — the polled body
                // cannot be trusted. Heal only when the declared date has
                // exactly one meeting in the whole city, which makes the body
                // question moot.
                let healedMeetingId: string | null = null;
                if (!freshRead && stored && !stored.councilMeetingId && !stored.dismissedAt && polledMeeting) {
                    const declared = d.meetingDate?.slice(0, 10)
                        ?? (stored.meetingDate ? stored.meetingDate.toISOString().slice(0, 10) : null);
                    if (declared) {
                        const sameDay = cityMeetings.filter(m => m.localDate === declared);
                        if (sameDay.length === 1) healedMeetingId = sameDay[0].id;
                    }
                }
                // Never for a candidate a decision holds: that link already says
                // where the document belongs.
                const pinned = typedAdas.has(d.ada) && !promoted;
                if (pinned) {
                    councilMeetingId = task.councilMeetingId;
                    healedMeetingId = null;
                }

                const placedOn = freshRead ? councilMeetingId : healedMeetingId;
                if (placedOn && placedOn !== task.councilMeetingId && placedOn !== stored?.councilMeetingId
                    && !promoted && !stored?.dismissedAt) {
                    meetingsWithNewCandidates.add(placedOn);
                }

                await tx.decisionCandidate.upsert({
                    where: { cityId_ada: { cityId: task.cityId, ada: d.ada } },
                    create: {
                        cityId: task.cityId,
                        ada: d.ada,
                        title: d.title,
                        pdfUrl: d.pdfUrl,
                        publishDate: d.publishDate ? new Date(d.publishDate) : null,
                        protocolNumber: d.protocolNumber,
                        meetingDate: d.meetingDate ? new Date(`${d.meetingDate}T00:00:00Z`) : null,
                        decisionNumber: d.decisionNumber,
                        readStatus: d.readStatus,
                        councilMeetingId,
                        subjectId: d.subjectId,
                        confidence: d.confidence,
                        reasoning: d.reasoning,
                        decisionId: promoted?.id ?? null,
                    },
                    update: {
                        // Reading fields refresh only when this poll actually read
                        // the document — a knownDecisions echo carries no new
                        // information and must not blank a stored reading.
                        ...(freshRead ? {
                            meetingDate: d.meetingDate ? new Date(`${d.meetingDate}T00:00:00Z`) : null,
                            decisionNumber: d.decisionNumber,
                            readStatus: d.readStatus,
                            councilMeetingId,
                        } : pinned ? { councilMeetingId } : (healedMeetingId ? { councilMeetingId: healedMeetingId } : {})),
                        // Typing the ΑΔΑ again is the answer to an earlier dismissal.
                        ...(pinned ? { dismissedAt: null } : {}),
                        // The suggestion is recorded once, as made; later polls
                        // never overwrite an accepted suggestion's record.
                        ...(d.subjectId && !promoted ? { subjectId: d.subjectId, confidence: d.confidence, reasoning: d.reasoning } : {}),
                        ...(promoted ? { decisionId: promoted.id } : {}),
                    },
                });

                // Promotion copies the document's self-declared identity onto the Decision.
                // A number that the office typed stays the office's
                // (issue 1029); the derivation compares the two. An echo of a known
                // document carries the number of an earlier read: it fills a
                // Decision that has none, and never replaces one, which a person
                // or an extraction may have written since.
                const documentNumber = promoted?.decisionNumberSetByOffice || (!freshRead && promoted?.decisionNumber) ? null : d.decisionNumber;
                if (promoted?.enteredByOffice && documentNumber && documentNumber !== promoted.decisionNumber) {
                    renumberedEntries.push({ subjectId: promoted.subjectId, councilMeetingId: promoted.subject.councilMeetingId });
                }
                if (promoted && (documentNumber || d.meetingDate)) {
                    await tx.decision.update({
                        where: { id: promoted.id },
                        data: {
                            ...(documentNumber ? { decisionNumber: documentNumber } : {}),
                            ...(d.meetingDate ? { meetingDate: new Date(`${d.meetingDate}T00:00:00Z`) } : {}),
                        },
                    });
                }
            }
        }
    }, {
        // The list holds every document of the poll window, up to several hundred,
        // and each one is written on its own. Past the limit, the results of the
        // whole poll roll back.
        timeout: 60_000,
    });

    // --- Process extraction results (excerpt, attendance, votes) ---
    // Each subject is wrapped in its own transaction for atomicity:
    // partial failures roll back individual subjects without blocking others.
    // Uses deleteMany + createMany instead of N individual upserts.
    let extractedCount = 0;
    if (result.extractions) {
        for (const decision of result.extractions.decisions) {
            try {
                await prisma.$transaction(async (tx) => {
                    // Skip extraction for subjects without a linked document — the backend
                    // match may have been wrong (ADA conflict), so this data is unreliable.
                    // A Decision alone does not say so: the office's entry can have no document.
                    const existingDecision = withDocument(await tx.decision.findFirst({
                        where: { subjectId: decision.subjectId },
                        select: { id: true, subjectId: true, pdfUrl: true, title: true, protocolNumber: true, publishDate: true, ada: true, decisionNumber: true, decisionNumberSetByOffice: true, enteredByOffice: true },
                    }));
                    if (!existingDecision) {
                        console.log(`Skipping extraction for subject ${decision.subjectId} — no linked document`);
                        return;
                    }

                    // The extracted Αρ. Απόφασης goes to decisionNumber, never to
                    // protocolNumber: Diavgeia's protocol field is municipality-defined
                    // and stays a faithful mirror of what Diavgeia published. Older
                    // tasks versions sent this value under `protocolNumber`, but that
                    // slot could carry Diavgeia's protocol instead of the decision's
                    // own number, so it is not trusted here — during deploy skew the
                    // number stays null and the next poll's reading fills it.
                    const extractedDecisionNumber = decision.decisionNumber ?? null;
                    // The office's entry keeps the number that the office typed and its
                    // «Περίληψη» (issue 1029). The reading still keeps the document's own in `extraction`.
                    const entered = existingDecision.enteredByOffice;

                    // 1. Update Decision excerpt, references, and backfill metadata if missing
                    await tx.decision.updateMany({
                        where: { subjectId: decision.subjectId },
                        data: {
                            excerpt: decision.excerpt || null,
                            references: decision.references || null,
                            ...(entered ? {} : { summary: decision.summary || null }),
                            // A decision with no ΑΔΑ carries the number its clerk
                            // typed from the document; the reading only fills a gap.
                            ...(!existingDecision.decisionNumberSetByOffice && extractedDecisionNumber && (existingDecision.ada || !existingDecision.decisionNumber)
                                ? { decisionNumber: extractedDecisionNumber } : {}),
                            ...(!existingDecision.title && decision.diavgeiaTitle ? { title: decision.diavgeiaTitle } : {}),
                            ...(!existingDecision.protocolNumber && decision.diavgeiaProtocolNumber ? { protocolNumber: decision.diavgeiaProtocolNumber } : {}),
                            ...(!existingDecision.publishDate && decision.diavgeiaPublishDate ? { publishDate: new Date(decision.diavgeiaPublishDate) } : {}),
                        },
                    });

                    // 1b. Keep what the document states, as read, beside the derived rows.
                    await storeDecisionFacts(tx, existingDecision.id, decision, { taskId, extractorVersion: task.version != null ? String(task.version) : null, entered });

                    // TODO: Re-enable once the codebase stops using `agendaItemIndex !== null`
                    // as a proxy for "is a regular agenda item". Currently, most display
                    // and categorization logic (categorizeSubjects, sidebar, the meeting decisions page,
                    // subject-card, MinutesPreviewContent, subject-helpers upsert matching,
                    // etc.) assumes outOfAgenda subjects have agendaItemIndex === null.
                    // Setting it here causes them to be miscategorized as regular agenda
                    // items across the UI. To enable this, those checks need to use
                    // nonAgendaReason as the primary discriminator instead.
                    //
                    // 4. Update agendaItemIndex from subjectInfo for outOfAgenda subjects
                    // if (decision.subjectInfo?.number != null) {
                    //     await tx.subject.updateMany({
                    //         where: {
                    //             id: decision.subjectId,
                    //             agendaItemIndex: null,
                    //             nonAgendaReason: 'outOfAgenda',
                    //         },
                    //         data: { agendaItemIndex: decision.subjectInfo.number },
                    //     });
                    // }
                });

                extractedCount++;
            } catch (error) {
                console.error(`Failed to write extraction data for subject ${decision.subjectId}:`, error);
            }

            // Log unmatched members (outside transaction — informational only)
            if (decision.unmatchedMembers.length > 0) {
                for (const name of decision.unmatchedMembers) {
                    console.log(`  Unmatched member "${name}" in subject "${decision.subjectId}"`);
                }
            }

            // Log per-decision warnings from validation
            if (decision.warnings && decision.warnings.length > 0) {
                for (const w of decision.warnings) {
                    console.log(`  [${w.severity}] ${w.code}: ${w.message} (subject ${decision.subjectId})`);
                }
            }
        }

        // One derivation over every stored page of the meeting: the roll
        // call and the changes are resolved from all of them, so a poll that read one
        // new page only adds that page. A page whose write failed keeps its previous
        // reading, which is whole.
        try {
            const derived = await deriveAndPersist(task.cityId!, task.councilMeetingId!, taskId);
            console.log(`Derived ${derived.attendance.length} attendance rows, ${derived.votes.length} vote rows, ${derived.rollCall.length} roll-call rows, ${derived.events.length} events, ${derived.issues.length} issues`);
        } catch (error) {
            console.error('Derivation after poll failed:', error);
        }

        if (result.extractions.warnings.length > 0) {
            console.log(`Extraction warnings (${result.extractions.warnings.length}):`);
            for (const w of result.extractions.warnings) {
                console.log(`  - ${w}`);
            }
        }
    }

    // The derivation above covers the polled meeting; an echo can fill the number of an item of another one.
    const toRederive = renumberedEntries.filter(e => !result.extractions || e.councilMeetingId !== task.councilMeetingId);
    if (toRederive.length > 0) await rederiveMeetingsOfSubjects(toRederive.map(e => e.subjectId));

    // Enrich responseBody with post-processing counts so the batch completion
    // hook (checkBatchCompletionAndAlert) can read accurate totals from DB.
    // Wrapped in try/catch because this runs after the main transaction committed —
    // a failure here should not mark the task as failed when decisions were already persisted.
    try {
        // Same query the decisions page uses, so the alert and the UI agree on
        // what needs triage after this run.
        const unresolved = await getUnresolvedCandidatesForMeeting(task.cityId, task.councilMeetingId);
        const unread = await countDecisionsOwedReading(task.cityId, task.councilMeetingId);
        const reads = result.decisions ?? [];
        await prisma.taskStatus.update({
            where: { id: taskId },
            data: {
                responseBody: JSON.stringify({
                    ...result,
                    _processedCounts: {
                        matches: processedCount,
                        reassignments: reassignmentCount,
                        conflicts: conflictCount,
                        extractions: extractedCount,
                        unplaced: unresolved.length,
                        suggested: unresolved.filter(c => c.subjectId !== null).length,
                        unmatchedSubjects: result.unmatchedSubjects.length,
                        readIssues: reads.filter(d => d.readStatus === 'unreadable' || d.readStatus === 'no_meeting_date').length,
                        unread,
                    },
                }),
            },
        });
    } catch (enrichError) {
        console.error(`Failed to enrich responseBody for task ${taskId} (decisions already persisted):`, enrichError);
    }

    console.log(`Poll decisions completed: ${processedCount} matched, ${extractedCount} extracted, ${reassignmentCount} reassigned, ${conflictCount} conflicts, ${result.unmatchedSubjects.length} unmatched, ${result.ambiguousSubjects.length} ambiguous`);

    // Through after(): the task service waits on this callback with a
    // timeout, and a poll that placed decisions on many meetings must not
    // hold it open while their polls start.
    const followUps = [...meetingsWithNewCandidates];
    if (followUps.length > 0) after(() => pollMeetingsWithNewCandidates(task.cityId, followUps));

    // The last decision of the meeting may have arrived: the minutes go out
    // as soon as they are complete, not at the next cron run (#874).
    after(() => sendReadyDocuments(task.cityId, task.councilMeetingId));
}

/**
 * Poll the meetings a poll just placed new decisions on — a fresh reading
 * that declares them, or an orphan the heal assigned. A poll matches only its
 * own meeting's subjects, so without this those decisions sit unmatched until
 * something polls their meeting — days, with the cron's backoff or paused.
 * A decision already placed there triggers nothing, so a follow-up never
 * bounces back; a chain continues only while polls keep placing new ones.
 * Failures are logged, never raised: the triggering poll has already committed.
 */
async function pollMeetingsWithNewCandidates(cityId: string, meetingIds: string[]) {
    try {
        const meetings = await prisma.councilMeeting.findMany({
            where: {
                ...AWAITING_DECISIONS_MEETING_WHERE,
                cityId,
                id: { in: meetingIds },
                taskStatuses: { none: { type: 'pollDecisions', status: { in: ['pending', 'processing'] } } },
            },
            select: { id: true },
        });
        for (const meeting of meetings) {
            try {
                await pollDecisionsForMeeting(cityId, meeting.id, { silent: true });
                console.log(`Polling ${cityId}/${meeting.id}: an earlier poll placed new decisions on it`);
            } catch (error) {
                console.error(`Failed to start follow-up poll for ${cityId}/${meeting.id}:`, error);
            }
        }
    } catch (error) {
        console.error(`Failed to start follow-up polls for ${cityId}:`, error);
    }
}
