// Server-only: no auth check. The callers authorize first — the decisions
// route with a session, the MCP admin tools with a token.
import "server-only";
import { Prisma } from '@prisma/client';
import prisma from './prisma';
import { getDecisionsForMeeting, getExtractedDataForMeeting, DECISION_ELIGIBLE_SUBJECT_WHERE } from './decisions';
import { getBackedDecisionIds, getUnresolvedCandidatesForMeeting } from './decisionCandidates';
import { explainMeeting } from '@/lib/derivation/persist';
import { NotFoundError } from '@/lib/api/errors';
import { SUBJECT_AGENDA_ORDER } from './subjectOrder';

const meetingDecisionSubjectSelect = {
    id: true,
    name: true,
    agendaSectionIndex: true,
    agendaItemIndex: true,
    nonAgendaReason: true,
} satisfies Prisma.SubjectSelect;

/**
 * Everything about the decisions of one meeting: the subjects that take one,
 * the decisions linked to them, the candidates not linked yet, and the
 * derivation of attendance and votes. The page tracks its own ΑΔΑ lookups,
 * so the lookups of a meeting are not read here: getRecentAdaLookups has them.
 * An unknown meeting throws NotFoundError, instead of answering with empty lists.
 */
export async function getMeetingDecisionsView(cityId: string, meetingId: string) {
    const meeting = await prisma.councilMeeting.findUnique({
        where: { cityId_id: { cityId, id: meetingId } },
        select: { id: true },
    });
    if (!meeting) throw new NotFoundError('Council meeting not found');

    // The derivation is read-only and pure over rows already fetched for it, so
    // the page gets the issues and the per-row origins with the decisions
    // themselves rather than on a second round trip.
    const [subjects, decisions, extractedData, candidates, derivation] = await Promise.all([
        prisma.subject.findMany({
            where: { cityId, councilMeetingId: meetingId, ...DECISION_ELIGIBLE_SUBJECT_WHERE },
            orderBy: [...SUBJECT_AGENDA_ORDER],
            select: meetingDecisionSubjectSelect,
        }),
        getDecisionsForMeeting(cityId, meetingId),
        getExtractedDataForMeeting(cityId, meetingId),
        getUnresolvedCandidatesForMeeting(cityId, meetingId),
        explainMeeting(cityId, meetingId),
    ]);

    // Unlink is only reversible when a candidate row backs the decision
    // (onDelete: SetNull returns it to the unplaced pool). The UI warns
    // before unlinking the unbacked rest (legacy ADA-less decisions).
    const backedIds = await getBackedDecisionIds(decisions.map((d) => d.id));
    const decisionsWithBacking = decisions.map((d) => ({ ...d, candidateBacked: backedIds.has(d.id) }));

    return { subjects, decisions: decisionsWithBacking, extractedData, candidates, derivation };
}
