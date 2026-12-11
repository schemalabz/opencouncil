import 'server-only';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db/prisma';
import type { PollDecisionsRequest, PollDecisionsResult } from '@/lib/apiTypes';
import type { AdaLookupOutcome } from '@/lib/db/types';
import { ADA_LOOKUP_SETTLE_MS } from '@/lib/db/types/adaLookups';
import { meetingNameSelect } from '@/lib/db/types';
import { meetingLabelInCity } from '@/lib/meetingName';

const lookupTaskSelect = { status: true, responseBody: true, updatedAt: true } satisfies Prisma.TaskStatusSelect;
type LookupTask = Prisma.TaskStatusGetPayload<{ select: typeof lookupTaskSelect }>;

/** A task body written by another version, or cut short, reads as nothing instead of throwing. */
function parseBody<T>(body: string | null): Partial<T> | null {
    if (!body) return null;
    try {
        return JSON.parse(body) as Partial<T>;
    } catch {
        return null;
    }
}

/** What a pollDecisions task found for one typed ΑΔΑ. */
export async function getAdaLookupOutcome(cityId: string, meetingId: string, taskId: string, ada: string): Promise<AdaLookupOutcome> {
    const task = await prisma.taskStatus.findFirst({
        where: { id: taskId, cityId, councilMeetingId: meetingId, type: 'pollDecisions' },
        select: lookupTaskSelect,
    });
    if (!task) return { state: 'failed' };
    return outcomeOfTask(cityId, task, ada);
}

async function outcomeOfTask(cityId: string, task: LookupTask, ada: string): Promise<AdaLookupOutcome> {
    if (task.status === 'pending' || task.status === 'processing') return { state: 'running' };
    if (task.status !== 'succeeded') return { state: 'failed' };

    const lookup = parseBody<PollDecisionsResult>(task.responseBody)?.lookups?.find(l => l.ada === ada);
    if (!lookup) return { state: 'failed' };
    if (lookup.outcome === 'not_found') return { state: 'notFound' };
    if (lookup.outcome === 'error') return { state: 'error' };

    const candidate = await prisma.decisionCandidate.findUnique({
        where: { cityId_ada: { cityId, ada } },
        select: {
            id: true,
            readStatus: true,
            decision: {
                select: {
                    subjectId: true,
                    subject: { select: { name: true, agendaItemIndex: true, councilMeetingId: true, councilMeeting: { select: { ...meetingNameSelect, city: { select: { timezone: true } } } } } },
                },
            },
        },
    });
    if (!candidate && Date.now() - task.updatedAt.getTime() < ADA_LOOKUP_SETTLE_MS) return { state: 'running' };
    const holder = candidate?.decision;
    // The page's candidate list leaves such a document out, so a found one
    // would otherwise read as a search that did not finish.
    if (candidate && !holder && candidate.readStatus === 'not_a_decision') return { state: 'notADecision' };
    return {
        state: 'found',
        candidateId: candidate && !candidate.decision ? candidate.id : null,
        organizationLabel: lookup.organizationLabel,
        linkedTo: holder
            ? {
                subjectId: holder.subjectId,
                meetingId: holder.subject.councilMeetingId,
                meetingName: meetingLabelInCity(holder.subject.councilMeeting, 'el'),
                subjectName: holder.subject.name,
                agendaItemIndex: holder.subject.agendaItemIndex,
            }
            : null,
    };
}

/** The polls of a meeting read for their typed ΑΔΑ values: enough to cover one working session. */
const RECENT_LOOKUP_POLLS = 5;

export interface RecentAdaLookup {
    taskId: string;
    ada: string;
    requestedAt: Date;
    outcome: AdaLookupOutcome;
}

/**
 * What the meeting's most recent ΑΔΑ lookups found, newest first. The
 * decisions page tracks its own lookup in the browser; an assistant that
 * starts a lookup through start_task reads the outcome here.
 */
export async function getRecentAdaLookups(cityId: string, meetingId: string): Promise<RecentAdaLookup[]> {
    const tasks = await prisma.taskStatus.findMany({
        where: {
            cityId, councilMeetingId: meetingId, type: 'pollDecisions',
            // The cron's polls carry no typed ΑΔΑ; skip them in the database.
            requestBody: { contains: '"lookupAdas"' },
        },
        orderBy: { createdAt: 'desc' },
        take: RECENT_LOOKUP_POLLS,
        select: { id: true, requestBody: true, createdAt: true, ...lookupTaskSelect },
    });

    const requested = tasks.flatMap(task =>
        (parseBody<PollDecisionsRequest>(task.requestBody)?.lookupAdas ?? []).map(ada => ({ task, ada })));
    return Promise.all(requested.map(async ({ task, ada }) => ({
        taskId: task.id,
        ada,
        requestedAt: task.createdAt,
        outcome: await outcomeOfTask(cityId, task, ada),
    })));
}
