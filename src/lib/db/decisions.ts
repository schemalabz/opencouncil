// Server-only: not a "use server" module, so these functions are never client
// -invocable actions. The user-facing path goes through the decisions API route
// (gated per-method by withUserAuthorizedToEdit({ cityId })); the write path is
// also driven by the pollDecisions service task, which has no user session — so
// gating must stay at the callers, not inside these functions.
import "server-only";
import prisma from './prisma';
import { localCalendarDate } from '@/lib/formatters/time';
import { rederiveMeetingQuietly, rederiveMeetingsOfSubjects } from '@/lib/derivation/rederive';
import { decisionEntrySelect } from '@/lib/decisions/entry';
import { subjectDecisionSelect } from './types/decision';
import { preferBySource } from '@/lib/derivation/types';
import { AttendanceStatus, DataSource, Decision, Prisma, VoteType } from '@prisma/client';

/** Subjects eligible for decisions: agenda + out-of-agenda, excluding withdrawn.
 *  Shared between decision count queries and the polling pipeline. */
export { DECISION_ELIGIBLE_SUBJECT_WHERE } from './decisionEligibility';
import { DECISION_ELIGIBLE_SUBJECT_WHERE, owedReadingWhere } from './decisionEligibility';

/**
 * Who linked a decision by hand, as the decisions page names them. Only the
 * name and the email: the rest of a user row (phone, consents, superadmin
 * flag) is no business of the people who read a meeting's decisions. The
 * task row is left out too: no reader uses it.
 */
const decisionWithSourceSelect = {
    ...subjectDecisionSelect,
    extraction: true,
    updatedAt: true,
    createdBy: { select: { name: true, email: true } },
    /** Who entered the decision from the Draft Minutes (issue 1029); null when nobody did, or the account is gone. */
    enteredBy: { select: { name: true, email: true } },
} satisfies Prisma.DecisionSelect;

export type DecisionWithSource = Prisma.DecisionGetPayload<{ select: typeof decisionWithSourceSelect }> & {
    /** True when a DecisionCandidate row backs this decision, making unlink reversible. Set by getMeetingDecisionsView. */
    candidateBacked?: boolean;
};

export async function getDecisionsForMeeting(cityId: string, meetingId: string): Promise<DecisionWithSource[]> {
    return prisma.decision.findMany({
        where: {
            subject: {
                cityId,
                councilMeetingId: meetingId,
            },
        },
        select: decisionWithSourceSelect,
    });
}

/** The linked decisions of a meeting that a poll should have read, and did not (`owedReadingWhere`). */
export async function countDecisionsOwedReading(cityId: string, meetingId: string): Promise<number> {
    return prisma.subject.count({ where: owedReadingWhere(cityId, meetingId) });
}

export interface UpsertDecisionData {
    subjectId: string;
    pdfUrl: string;
    decisionNumber?: string;
    protocolNumber?: string;
    ada?: string;
    title?: string;
    publishDate?: Date;
    taskId?: string;
    createdById?: string;
}

/**
 * What a decision document yields once it is read: the excerpt and the legal
 * references on the decision itself, and the attendance and the votes extracted
 * from it. Named once, because four writes have to clear exactly this set —
 * replacing a document, resetting an extraction, unlinking a decision, and
 * moving a decision to the subject that claims its ΑΔΑ
 * (`applyCandidateConflictResolution` in ./decisionCandidates, through
 * `removeDecisionInTx`).
 *
 * The last two then delete the decision row, so the excerpt update is a no-op
 * for them. The attendance and the votes are not: those rows cascade from
 * Subject, not from Decision, so they outlive the decision and leave the subject
 * stating votes from a document it no longer carries.
 *
 * Run the returned writes inside the caller's transaction, beside the write they
 * belong to.
 */
function clearDecisionDerivedFacts(tx: Prisma.TransactionClient, subjectId: string) {
    return [
        tx.decision.updateMany({ where: { subjectId, enteredByOffice: false }, data: CLEARED_EXTRACTION }),
        tx.decision.updateMany({ where: { subjectId, enteredByOffice: true }, data: CLEARED_READING_OF_ENTRY }),
        tx.subjectAttendance.deleteMany({ where: { subjectId, source: DataSource.decision } }),
        tx.subjectVote.deleteMany({ where: { subjectId, source: DataSource.decision } }),
    ];
}

const heldDocumentSelect = { ada: true, decisionNumber: true, decisionNumberSetByOffice: true, ...decisionEntrySelect } satisfies Prisma.DecisionSelect;
type HeldDocument = Prisma.DecisionGetPayload<{ select: typeof heldDocumentSelect }>;

const getHeldDocument = (subjectId: string): Promise<HeldDocument | null> =>
    prisma.decision.findUnique({ where: { subjectId }, select: heldDocumentSelect });

const pointsElsewhere = (held: HeldDocument | null, data: Pick<UpsertDecisionData, 'ada' | 'pdfUrl'>): boolean =>
    held !== null && ((data.ada ?? null) !== held.ada || data.pdfUrl !== held.pdfUrl);

/**
 * Whether a write would point the subject at another document than the one
 * it holds: another ΑΔΑ, or another PDF. A corrected number of the same
 * document is not another document. A decision the office entered with no
 * document yet holds none, so the write fills it and replaces nothing.
 */
export async function replacesLinkedDocument(data: Pick<UpsertDecisionData, 'subjectId' | 'ada' | 'pdfUrl'>): Promise<boolean> {
    const held = await getHeldDocument(data.subjectId);
    return held?.pdfUrl != null && pointsElsewhere(held, data);
}

/**
 * Link a decision document to a subject, or replace the one it carries.
 *
 * Replacing the document drops what the previous one yielded, in the same
 * transaction that swaps it: an editor who corrects a wrong ΑΔΑ must never be
 * shown the old document's attendance and votes underneath the new number, and
 * the page's own rule is that everything a row states comes from one document.
 * Re-pointing at the same document — the same ΑΔΑ submitted twice, a corrected
 * decision number — keeps them, because they still describe what is linked.
 * A corrected number still re-derives the meeting: a range of decisions that
 * a page names («στις με αρ. 31 – 33») can cover the subject under the new
 * number and not under the old one.
 *
 * With `replace`, a new document gets a new Decision row instead of rewriting
 * the old one, in the same transaction. A candidate that backed the old row
 * then returns to its meeting, instead of backing a document it never was.
 * A decision the office entered keeps its row and takes the new document. A
 * number that the office typed, or that the person linking the document types,
 * stays on it; a number that came from the old document goes with that document.
 */
export async function upsertDecision(data: UpsertDecisionData, options: { replace?: boolean } = {}): Promise<Decision> {
    const held = await getHeldDocument(data.subjectId);
    const replacesDocument = pointsElsewhere(held, data);
    const entered = held?.enteredByOffice ? held : null;
    const keepsNumber = entered !== null && (entered.decisionNumberSetByOffice || !replacesDocument);
    const decisionNumber = data.decisionNumber ?? (keepsNumber ? entered.decisionNumber : null);
    // The same document sent again with the number that came from it types nothing.
    const typesNumber = Boolean(data.decisionNumber) && (replacesDocument || data.decisionNumber !== held?.decisionNumber);
    const changesNumber = held !== null && decisionNumber !== held.decisionNumber;

    const decision = await prisma.$transaction(async tx => {
        if (replacesDocument && options.replace) await removeDecisionInTx(tx, data.subjectId);
        else if (replacesDocument) await Promise.all(clearDecisionDerivedFacts(tx, data.subjectId));
        return tx.decision.upsert({
            where: { subjectId: data.subjectId },
            create: {
                subjectId: data.subjectId,
                pdfUrl: data.pdfUrl,
                decisionNumber: data.decisionNumber ?? null,
                protocolNumber: data.protocolNumber ?? null,
                ada: data.ada ?? null,
                title: data.title ?? null,
                publishDate: data.publishDate ?? null,
                taskId: data.taskId ?? null,
                createdById: data.createdById ?? null,
            },
            update: {
                pdfUrl: data.pdfUrl,
                decisionNumber,
                decisionNumberSetByOffice: entered !== null && (typesNumber || entered.decisionNumberSetByOffice),
                protocolNumber: data.protocolNumber ?? null,
                ada: data.ada ?? null,
                title: data.title ?? null,
                publishDate: data.publishDate ?? null,
                // The source and the stated session follow the document: a new
                // document is the new author's, a correction to the same one
                // keeps its origin.
                ...(replacesDocument
                    ? { taskId: data.taskId ?? null, createdById: data.createdById ?? null, meetingDate: null }
                    : {}),
            },
        });
    });
    if (replacesDocument || changesNumber) await rederiveMeetingsOfSubjects([data.subjectId]);
    return decision;
}

/**
 * Drop the decision of a subject, with what its document yielded, inside the
 * caller's transaction. A candidate that backed it returns to its meeting
 * (onDelete: SetNull). A subject without a decision is left as it is.
 *
 * A decision the office entered (issue 1029) stays as the entry: only what the
 * document brought goes, its number among it, and its candidate returns to its
 * meeting as well.
 */
export async function removeDecisionInTx(tx: Prisma.TransactionClient, subjectId: string): Promise<void> {
    await Promise.all(clearDecisionDerivedFacts(tx, subjectId));
    await tx.decisionCandidate.updateMany({ where: { decision: { subjectId, enteredByOffice: true } }, data: { decisionId: null } });
    await tx.decision.updateMany({
        where: { subjectId, enteredByOffice: true },
        data: { pdfUrl: null, ada: null, title: null, publishDate: null, protocolNumber: null, meetingDate: null, taskId: null, createdById: null },
    });
    await tx.decision.updateMany({ where: { subjectId, enteredByOffice: true, decisionNumberSetByOffice: false }, data: { decisionNumber: null } });
    await tx.decision.deleteMany({ where: { subjectId, enteredByOffice: false } });
}

export async function deleteDecision(subjectId: string): Promise<void> {
    await prisma.$transaction(tx => removeDecisionInTx(tx, subjectId));
    await rederiveMeetingsOfSubjects([subjectId]);
}

/**
 * What a reading left on a Decision, cleared: the text, the facts it stated and
 * the audit of the read. Every column the extraction writes belongs here, or
 * "reset" leaves the subject counting as read (`incomplete`,
 * `unmatchedNames`) and the derivation rebuilding rows from the surviving
 * `extraction`.
 */
/**
 * The same set on a decision the office entered: the summary and the result
 * phrase are the office's (issue 1029), not the reading's, so they stay.
 */
const CLEARED_READING_OF_ENTRY = {
    excerpt: null, references: null,
    mayorPresent: null, declaredItemNumber: null, declaredOutOfAgenda: null,
    incomplete: false, unmatchedNames: [], extractorVersion: null, extraction: Prisma.DbNull,
} satisfies Prisma.DecisionUpdateManyMutationInput;

const CLEARED_EXTRACTION = {
    ...CLEARED_READING_OF_ENTRY, summary: null, voteResultPhrase: null,
} satisfies Prisma.DecisionUpdateManyMutationInput;

export async function resetExtractionForSubject(subjectId: string): Promise<void> {
    await prisma.$transaction(async tx => {
        await Promise.all(clearDecisionDerivedFacts(tx, subjectId));
    });
    await rederiveMeetingsOfSubjects([subjectId]);
}

/**
 * Clear extracted data for all decisions in a meeting, keeping the decision
 * links (pdfUrl, ada, protocolNumber) intact. Removes:
 * - everything a reading wrote on the Decision rows (CLEARED_EXTRACTION)
 * - decision-sourced SubjectAttendance and SubjectVote records
 * - the meeting's roll call and its decision-sourced AttendanceEvent rows —
 *   the events are what the arrivals/departures block prints from, and leaving
 *   them behind keeps a cleared meeting stating changes it no longer holds
 *   documents for.
 *
 * Re-derives the meeting afterward. The derivation then refuses (no reading
 * left), so the cleared tables stay empty, unless the office entered the meeting
 * (issue 1029): the rows then come from the entry.
 */
export async function clearExtractedDataForMeeting(cityId: string, meetingId: string): Promise<{ clearedCount: number }> {
    // Get all subject IDs for this meeting
    const subjects = await prisma.subject.findMany({
        where: { cityId, councilMeetingId: meetingId },
        select: { id: true },
    });
    const subjectIds = subjects.map(s => s.id);

    if (subjectIds.length === 0) return { clearedCount: 0 };

    // Clear all extracted data atomically to avoid partial state on failure
    const [updated] = await prisma.$transaction([
        prisma.decision.updateMany({
            where: { subjectId: { in: subjectIds }, enteredByOffice: false },
            data: CLEARED_EXTRACTION,
        }),
        prisma.decision.updateMany({
            where: { subjectId: { in: subjectIds }, enteredByOffice: true },
            data: CLEARED_READING_OF_ENTRY,
        }),
        prisma.subjectAttendance.deleteMany({
            where: { subjectId: { in: subjectIds }, source: DataSource.decision },
        }),
        prisma.subjectVote.deleteMany({
            where: { subjectId: { in: subjectIds }, source: DataSource.decision },
        }),
        prisma.meetingAttendance.deleteMany({
            where: { cityId, councilMeetingId: meetingId, source: DataSource.decision },
        }),
        prisma.attendanceEvent.deleteMany({
            where: { cityId, councilMeetingId: meetingId, source: DataSource.decision },
        }),
    ]);

    await rederiveMeetingQuietly(cityId, meetingId);

    return { clearedCount: updated.count };
}

export type MeetingDecisionCounts = Record<string, { linked: number; eligible: number }>;

export async function getDecisionCountsForCity(cityId: string): Promise<MeetingDecisionCounts> {
    // Count subjects eligible for decisions (agenda + out-of-agenda, not withdrawn)
    const eligible = await prisma.subject.groupBy({
        by: ['councilMeetingId'],
        where: { cityId, ...DECISION_ELIGIBLE_SUBJECT_WHERE },
        _count: true,
    });

    // Count subjects that have a linked decision
    const linked = await prisma.subject.groupBy({
        by: ['councilMeetingId'],
        where: { cityId, ...DECISION_ELIGIBLE_SUBJECT_WHERE, decision: { pdfUrl: { not: null } } },
        _count: true,
    });

    // Combine into a map
    const linkedMap = new Map(linked.map(r => [r.councilMeetingId, r._count]));
    const result: MeetingDecisionCounts = {};
    for (const row of eligible) {
        result[row.councilMeetingId] = {
            eligible: row._count,
            linked: linkedMap.get(row.councilMeetingId) ?? 0,
        };
    }
    return result;
}

export interface SubjectExtractedData {
    subjectId: string;
    attendance: { personId: string; personName: string; status: AttendanceStatus }[];
    votes: { personId: string; personName: string; voteType: VoteType }[];
}

export async function getExtractedDataForMeeting(
    cityId: string,
    meetingId: string
): Promise<SubjectExtractedData[]> {
    // Fetch attendance and votes for all subjects in the meeting
    const subjects = await prisma.subject.findMany({
        where: {
            cityId,
            councilMeetingId: meetingId,
            ...DECISION_ELIGIBLE_SUBJECT_WHERE,
        },
        select: {
            id: true,
            attendance: {
                select: {
                    personId: true,
                    status: true,
                    person: { select: { name: true } },
                },
                orderBy: { person: { name: 'asc' } },
            },
            votes: {
                select: {
                    personId: true,
                    voteType: true,
                    person: { select: { name: true } },
                },
                orderBy: { person: { name: 'asc' } },
            },
        },
    });

    return subjects
        .filter(s => s.attendance.length > 0 || s.votes.length > 0)
        .map(s => ({
            subjectId: s.id,
            attendance: s.attendance.map(a => ({
                personId: a.personId,
                personName: a.person.name,
                status: a.status,
            })),
            votes: s.votes.map(v => ({
                personId: v.personId,
                personName: v.person.name,
                voteType: v.voteType,
            })),
        }));
}

const meetingAttendanceSelect = {
    personId: true,
    status: true,
    source: true,
    person: { select: { name: true } },
} satisfies Prisma.MeetingAttendanceSelect;

export type MeetingAttendanceRecord = Prisma.MeetingAttendanceGetPayload<{ select: typeof meetingAttendanceSelect }>;

/**
 * The opening roll call, one row per person. The office's entry (source manual)
 * and the pages (source decision) can both state a person; the entry's row shows.
 */
export async function getMeetingAttendance(
    cityId: string,
    meetingId: string,
): Promise<MeetingAttendanceRecord[]> {
    const rows = await prisma.meetingAttendance.findMany({
        where: { cityId, councilMeetingId: meetingId },
        select: meetingAttendanceSelect,
        orderBy: { person: { name: 'asc' } },
    });
    return preferBySource(rows, r => r.personId);
}

/**
 * The decision a subject carries, as the subject page reads it over JSON.
 * `publishDate` is a city-local calendar date (`YYYY-MM-DD`); `updatedAt` is an
 * instant, because the page shows it as a relative time.
 */
export async function getDecisionForSubject(subjectId: string): Promise<{
    ada: string | null;
    decisionNumber: string | null;
    protocolNumber: string | null;
    title: string | null;
    pdfUrl: string;
    publishDate: string | null;
    updatedAt: string | null;
} | null> {
    const decision = await prisma.decision.findUnique({
        where: { subjectId },
        select: {
            ada: true, decisionNumber: true, protocolNumber: true, title: true, pdfUrl: true, publishDate: true, updatedAt: true,
            subject: { select: { councilMeeting: { select: { city: { select: { timezone: true } } } } } },
        },
    });
    // A decision the office entered has no document to show yet.
    if (!decision?.pdfUrl) return null;
    return {
        ada: decision.ada,
        decisionNumber: decision.decisionNumber,
        protocolNumber: decision.protocolNumber,
        title: decision.title,
        pdfUrl: decision.pdfUrl,
        // The city's calendar date, not the UTC one: Diavgeia publishes at a
        // wall-clock time, and a document published after 21:00 Athens-summer
        // carries the next UTC day. The reader wants the day the city saw.
        publishDate: decision.publishDate
            ? localCalendarDate(decision.publishDate, decision.subject.councilMeeting.city.timezone)
            : null,
        updatedAt: decision.updatedAt?.toISOString() ?? null,
    };
}
