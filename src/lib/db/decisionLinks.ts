// Server-only: no auth check. The callers authorize first — the decisions
// route with a session, the MCP admin tools with a token.
import "server-only";
import type { Decision, Prisma } from '@prisma/client';
import prisma from './prisma';
import { deleteDecision, replacesLinkedDocument, resetExtractionForSubject, upsertDecision, type UpsertDecisionData } from './decisions';
import { assignCandidate, getBackedDecisionIds } from './decisionCandidates';
import { withDocument } from '@/lib/decisions/document';
import { DecisionWriteError, SUBJECT_HAS_DECISION_MESSAGE } from '@/lib/utils/decisionWriteCause';
import { revalidateAfterResponse } from '@/lib/cache/afterResponse';

// The link writes of a meeting's decisions, with the checks every caller
// needs: the subject belongs to the meeting, and an ΑΔΑ is linked to one
// subject only. A refusal throws a DecisionWriteError that names its cause.
// A write refreshes the cached meetings of the city, for every caller.

const heldDecisionSelect = {
    id: true, ada: true, decisionNumber: true, protocolNumber: true, title: true, pdfUrl: true, publishDate: true,
    meetingDate: true, declaredItemNumber: true, declaredOutOfAgenda: true,
    extraction: true, extractorVersion: true,
} satisfies Prisma.DecisionSelect;
export type HeldDecision = Prisma.DecisionGetPayload<{ select: typeof heldDecisionSelect }> & {
    /** A candidate backs the decision, as on the decisions page: an unlink returns it to the meeting. */
    candidateBacked: boolean;
};

/**
 * The document fields of the decision that a subject holds, with its reading and
 * its backing, or null. A decision the office entered with no document yet
 * (issue 1029) holds none.
 */
export async function getHeldDecision(subjectId: string): Promise<HeldDecision | null> {
    const decision = withDocument(await prisma.decision.findUnique({ where: { subjectId }, select: heldDecisionSelect }));
    if (!decision) return null;
    const backedIds = await getBackedDecisionIds([decision.id]);
    return { ...decision, candidateBacked: backedIds.has(decision.id) };
}

const revalidateMeetings = (cityId: string) => revalidateAfterResponse({ tags: [`city:${cityId}:meetings`] });

async function requireSubjectInMeeting(cityId: string, meetingId: string, subjectId: string): Promise<void> {
    const subject = await prisma.subject.findFirst({
        where: { id: subjectId, cityId, councilMeetingId: meetingId },
        select: { id: true },
    });
    if (!subject) throw new DecisionWriteError({ code: 'subjectNotFound' }, 'Subject not found in this meeting');
}

/**
 * Link a candidate of the meeting to one of its subjects. A subject that
 * already holds a decision is refused, or, with `replace`, gets the candidate
 * in the old decision's place.
 */
export async function linkCandidate(
    cityId: string,
    meetingId: string,
    link: { candidateId: string; subjectId: string },
    options: { userId?: string; replace?: boolean } = {},
): Promise<void> {
    await requireSubjectInMeeting(cityId, meetingId, link.subjectId);
    await assignCandidate(cityId, meetingId, link.candidateId, link.subjectId, options.userId, { replace: options.replace });
    revalidateMeetings(cityId);
}

/**
 * What a document write does to a subject that already holds another document:
 * `update` rewrites the decision in place, as the decisions page expects;
 * `refuse` throws, so a caller never overwrites a link it did not look at;
 * `replace` swaps the decision out, and its candidate returns to the meeting.
 * A corrected number of the same document is an update in every mode.
 */
export type OnExistingDecision = 'update' | 'refuse' | 'replace';

/**
 * Link a document by its URL and numbers: a PDF from outside Diavgeia, an ΑΔΑ
 * typed by hand, or a corrected number of the decision a subject holds.
 */
export async function saveDecision(
    cityId: string,
    meetingId: string,
    data: Omit<UpsertDecisionData, 'taskId'>,
    onExisting: OnExistingDecision = 'update',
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
    if (onExisting === 'refuse' && await replacesLinkedDocument(data)) {
        throw new DecisionWriteError({ code: 'subjectHasDecision' }, SUBJECT_HAS_DECISION_MESSAGE);
    }
    const decision = await upsertDecision(data, { replace: onExisting === 'replace' });
    revalidateMeetings(cityId);
    return decision;
}

/**
 * Remove the decision of a subject. A candidate that backed it returns to the
 * meeting's candidates, and the answer says whether one did.
 */
export async function unlinkDecision(cityId: string, meetingId: string, subjectId: string): Promise<{ candidateReturned: boolean }> {
    await requireSubjectInMeeting(cityId, meetingId, subjectId);
    const held = await getHeldDecision(subjectId);
    await deleteDecision(subjectId);
    revalidateMeetings(cityId);
    return { candidateReturned: held?.candidateBacked ?? false };
}

/**
 * Clear the reading of the decision that a subject holds: the text, the facts
 * that the document states, and the attendance and the votes derived from it.
 * The link stays, and a later poll of the meeting reads the document again.
 * Answers with the decision, or with null for a subject that holds none: then
 * nothing is cleared and nothing is derived.
 */
export async function resetReading(cityId: string, meetingId: string, subjectId: string): Promise<HeldDecision | null> {
    await requireSubjectInMeeting(cityId, meetingId, subjectId);
    const held = await getHeldDecision(subjectId);
    if (!held) return null;
    await resetExtractionForSubject(subjectId);
    revalidateMeetings(cityId);
    return held;
}
