// Server-only: no auth check. The callers authorize first — the decisions
// route with a session, the MCP admin tools with a token.
import "server-only";
import type { Decision } from '@prisma/client';
import prisma from './prisma';
import { deleteDecision, upsertDecision, type UpsertDecisionData } from './decisions';
import { assignCandidate } from './decisionCandidates';
import { DecisionWriteError } from '@/lib/utils/decisionWriteCause';
import { revalidateAfterResponse } from '@/lib/cache/afterResponse';

/**
 * The link writes of a meeting's decisions, with the checks every caller
 * needs: the subject belongs to the meeting, and an ΑΔΑ is linked to one
 * subject only. A refusal throws a DecisionWriteError that names its cause.
 * A write refreshes the cached meetings of the city, for every caller.
 */

const revalidateMeetings = (cityId: string) => revalidateAfterResponse({ tags: [`city:${cityId}:meetings`] });

export async function requireSubjectInMeeting(cityId: string, meetingId: string, subjectId: string): Promise<void> {
    const subject = await prisma.subject.findFirst({
        where: { id: subjectId, cityId, councilMeetingId: meetingId },
        select: { id: true },
    });
    if (!subject) throw new DecisionWriteError({ code: 'subjectNotFound' }, 'Subject not found in this meeting');
}

/** Link a candidate of the meeting to one of its subjects. */
export async function linkCandidate(
    cityId: string,
    meetingId: string,
    link: { candidateId: string; subjectId: string },
    options: { userId?: string } = {},
): Promise<void> {
    await requireSubjectInMeeting(cityId, meetingId, link.subjectId);
    await assignCandidate(cityId, meetingId, link.candidateId, link.subjectId, options.userId);
    revalidateMeetings(cityId);
}

/**
 * Link a document by its URL and numbers: a PDF from outside Diavgeia, an ΑΔΑ
 * typed by hand, or a corrected number of the decision a subject holds.
 */
export async function saveDecision(
    cityId: string,
    meetingId: string,
    data: Omit<UpsertDecisionData, 'taskId'>,
): Promise<Decision> {
    // Decision.ada is unique: an ΑΔΑ already linked to another subject must
    // surface as a readable conflict, not a Prisma P2002.
    if (data.ada) {
        const holder = await prisma.decision.findUnique({ where: { ada: data.ada }, select: { subjectId: true } });
        if (holder && holder.subjectId !== data.subjectId) {
            throw new DecisionWriteError(
                { code: 'adaLinkedElsewhere', subjectId: holder.subjectId },
                'This decision is already linked to another subject',
            );
        }
    }
    await requireSubjectInMeeting(cityId, meetingId, data.subjectId);
    const decision = await upsertDecision(data);
    revalidateMeetings(cityId);
    return decision;
}

/** Remove the decision of a subject. A candidate that backed it returns to the meeting's candidates. */
export async function unlinkDecision(cityId: string, meetingId: string, subjectId: string): Promise<void> {
    await requireSubjectInMeeting(cityId, meetingId, subjectId);
    await deleteDecision(subjectId);
    revalidateMeetings(cityId);
}
