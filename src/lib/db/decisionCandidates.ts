import prisma from "./prisma";
import { localCalendarDate } from "@/lib/formatters/time";
import { shapeCandidates, type MeetingCandidate } from "./decisionCandidateShape";
import { DecisionWriteError } from "@/lib/utils/decisionWriteCause";
import { clearDecisionDerivedFacts } from "./decisions";
import { rederiveMeetingsOfSubjects } from "@/lib/derivation/rederive";

export { shapeCandidates, type MeetingCandidate, type AdaHolder } from "./decisionCandidateShape";

/**
 * Meeting-scoped access to DecisionCandidate (issue #617 phase 4).
 *
 * Unresolved rows (decisionId null, dismissedAt null) are the decisions we know
 * belong to a meeting but could not place automatically. Assigning one creates
 * the Decision and links it via decisionId; deleting the Decision reverts the
 * assignment through onDelete: SetNull — no code needed here for revert.
 */

/** The decision ids among `decisionIds` that a candidate row backs (unlink is reversible for these). */
export async function getBackedDecisionIds(decisionIds: string[]): Promise<Set<string>> {
    if (decisionIds.length === 0) return new Set();
    const backed = await prisma.decisionCandidate.findMany({
        where: { decisionId: { in: decisionIds } },
        select: { decisionId: true },
    });
    return new Set(backed.map(b => b.decisionId).filter((id): id is string => id !== null));
}

export async function getUnresolvedCandidatesForMeeting(cityId: string, meetingId: string): Promise<MeetingCandidate[]> {
    const rows = await prisma.decisionCandidate.findMany({
        where: {
            cityId,
            councilMeetingId: meetingId,
            decisionId: null,
            dismissedAt: null,
            // not_a_decision names the document, not the reader: agendas and
            // mayoral acts are nobody's work queue.
            readStatus: { not: 'not_a_decision' },
        },
        orderBy: [{ publishDate: 'asc' }, { ada: 'asc' }],
        select: {
            id: true, ada: true, title: true, pdfUrl: true, publishDate: true,
            meetingDate: true, decisionNumber: true, readStatus: true,
            subjectId: true, confidence: true, reasoning: true,
        },
    });
    if (rows.length === 0) return [];

    const [holders, city] = await Promise.all([
        prisma.decision.findMany({
            where: { ada: { in: rows.map(r => r.ada) } },
            select: { ada: true, subjectId: true, subject: { select: { name: true } } },
        }),
        prisma.city.findUniqueOrThrow({ where: { id: cityId }, select: { timezone: true } }),
    ]);

    return shapeCandidates(
        rows,
        holders
            .filter((h): h is typeof h & { ada: string } => h.ada !== null)
            .map(h => ({ ada: h.ada, subjectId: h.subjectId, subjectName: h.subject.name })),
        city.timezone,
    );
}

/**
 * Assign an unresolved candidate to a subject: creates the Decision and links
 * the candidate to it. Throws a DecisionWriteError naming the cause when the
 * subject already has a decision or the ADA is held elsewhere — the row panel
 * turns that cause into the sentence it shows.
 */
export async function assignCandidate(cityId: string, meetingId: string, candidateId: string, subjectId: string, userId?: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const candidate = await tx.decisionCandidate.findUnique({ where: { id: candidateId } });
        if (!candidate || candidate.cityId !== cityId || candidate.councilMeetingId !== meetingId) {
            throw new DecisionWriteError({ code: 'candidateNotFound' }, 'Candidate not found');
        }
        if (candidate.decisionId || candidate.dismissedAt) {
            throw new DecisionWriteError({ code: 'candidateResolved' }, 'Candidate is already resolved');
        }

        const subjectTaken = await tx.decision.findUnique({ where: { subjectId }, select: { id: true, enteredById: true, pdfUrl: true } });
        // A decision the office entered with no document yet takes the document;
        // its number stays the office's (issue 1029).
        const fillsEntry = subjectTaken !== null && subjectTaken.enteredById !== null && subjectTaken.pdfUrl === null;
        if (subjectTaken && !fillsEntry) {
            throw new DecisionWriteError({ code: 'subjectHasDecision' }, 'Subject already has a decision — remove it first');
        }

        const adaHolder = await tx.decision.findUnique({ where: { ada: candidate.ada }, select: { subjectId: true } });
        // The holder travels with the failure: a page that only says "linked
        // elsewhere" leaves the reader hunting for the row that holds it.
        if (adaHolder) {
            throw new DecisionWriteError(
                { code: 'adaLinkedElsewhere', subjectId: adaHolder.subjectId },
                'This decision is already linked to another subject',
            );
        }

        const documentFields = {
            ada: candidate.ada,
            title: candidate.title,
            pdfUrl: candidate.pdfUrl,
            protocolNumber: candidate.protocolNumber,
            publishDate: candidate.publishDate,
            meetingDate: candidate.meetingDate,
            createdById: userId ?? null,
        };
        const decision = fillsEntry
            ? await tx.decision.update({ where: { id: subjectTaken.id }, data: documentFields })
            : await tx.decision.create({ data: { subjectId, ...documentFields, decisionNumber: candidate.decisionNumber } });

        // Conditional terminal write: a dismissal that committed after the
        // read above must win — count 0 rolls the created Decision back.
        const linked = await tx.decisionCandidate.updateMany({
            where: { id: candidateId, decisionId: null, dismissedAt: null },
            data: {
                decisionId: decision.id,
                // Record the accepted placement when the pipeline had no suggestion;
                // an existing suggestion stays as-made for acceptance analysis.
                ...(candidate.subjectId ? {} : { subjectId }),
            },
        });
        if (linked.count === 0) throw new DecisionWriteError({ code: 'candidateResolved' }, 'Candidate is already resolved');
    });
}

export async function dismissCandidate(cityId: string, meetingId: string, candidateId: string): Promise<void> {
    // Conditional write: a concurrent assignment between read and update would
    // otherwise leave a row both assigned and dismissed.
    const updated = await prisma.decisionCandidate.updateMany({
        where: { id: candidateId, cityId, councilMeetingId: meetingId, decisionId: null, dismissedAt: null },
        data: { dismissedAt: new Date() },
    });
    if (updated.count === 0) {
        const candidate = await prisma.decisionCandidate.findUnique({ where: { id: candidateId }, select: { cityId: true, councilMeetingId: true } });
        if (!candidate || candidate.cityId !== cityId || candidate.councilMeetingId !== meetingId) {
            throw new DecisionWriteError({ code: 'candidateNotFound' }, 'Candidate not found');
        }
        throw new DecisionWriteError({ code: 'candidateResolved' }, 'Candidate is already resolved');
    }
}

/**
 * Put a dismissed candidate back among the unresolved ones.
 *
 * The page offers "Αναίρεση" on a dismissal, so the write that hides a
 * candidate needs a mirror. Conditional on `decisionId: null`: a candidate that
 * was dismissed and then linked by someone else is resolved, and reopening it
 * would show a decision twice.
 */
export async function undismissCandidate(cityId: string, meetingId: string, candidateId: string): Promise<void> {
    const updated = await prisma.decisionCandidate.updateMany({
        where: { id: candidateId, cityId, councilMeetingId: meetingId, decisionId: null, dismissedAt: { not: null } },
        data: { dismissedAt: null },
    });
    if (updated.count === 0) {
        const candidate = await prisma.decisionCandidate.findUnique({ where: { id: candidateId }, select: { cityId: true, councilMeetingId: true } });
        if (!candidate || candidate.cityId !== cityId || candidate.councilMeetingId !== meetingId) {
            throw new DecisionWriteError({ code: 'candidateNotFound' }, 'Candidate not found');
        }
        throw new DecisionWriteError({ code: 'candidateNotDismissed' }, 'Candidate is not dismissed');
    }
}

/** A candidate whose proposed subject collides with an ADA already held elsewhere. */
export interface CandidateConflict {
    candidateId: string;
    ada: string;
    /** sessionDate is the meeting's city-local calendar date, for grouping. */
    claimingSubject: { id: string; name: string; cityId: string; councilMeetingId: string; sessionDate: string };
    existingDecision: {
        title: string | null;
        pdfUrl: string | null;
        currentSubject: { id: string; name: string; cityId: string; councilMeetingId: string };
    } | null;
}

/**
 * Conflicting candidates: not dismissed, with a proposed subject, whose ADA a
 * Decision on a DIFFERENT subject already holds. Replaces the old
 * Subject.claimedAda listing — same shape, plus candidateId for resolution.
 *
 * Assigned rows are included: a poll can record a counter-proposal on the
 * holding decision's own backing row (see recordConflictClaim in
 * tasks/pollDecisions), which leaves subjectId pointing away from the
 * decision's subject. Backing rows that agree with their decision fall out
 * of the same-subject filter below. A row whose admin assignment overrode
 * the pipeline suggestion also surfaces here — the same disagreement, put
 * on record by a human instead of a poll; dismissing it aligns the record.
 */
export async function getConflictingCandidates(filter?: { cityId?: string; councilMeetingId?: string }): Promise<CandidateConflict[]> {
    // Suggested rows are a small triage queue; the cross-column disagreement
    // check (own decision on a different subject) happens over the fetch.
    const suggested = await prisma.decisionCandidate.findMany({
        where: {
            dismissedAt: null,
            subjectId: { not: null },
            ...(filter?.cityId ? { cityId: filter.cityId } : {}),
            ...(filter?.councilMeetingId ? { councilMeetingId: filter.councilMeetingId } : {}),
        },
        select: { id: true, ada: true, subjectId: true, decisionId: true, decision: { select: { subjectId: true } } },
    });
    const candidates = suggested.filter(c => c.decisionId === null || c.decision?.subjectId !== c.subjectId);
    if (candidates.length === 0) return [];

    const [holders, claimingSubjects] = await Promise.all([
        prisma.decision.findMany({
            where: { ada: { in: candidates.map(c => c.ada) } },
            select: {
                ada: true, title: true, pdfUrl: true,
                subject: { select: { id: true, name: true, cityId: true, councilMeetingId: true } },
            },
        }),
        prisma.subject.findMany({
            where: { id: { in: candidates.map(c => c.subjectId!).filter(Boolean) } },
            select: {
                id: true, name: true, cityId: true, councilMeetingId: true,
                decision: { select: { id: true } },
                councilMeeting: { select: { dateTime: true, city: { select: { timezone: true } } } },
            },
        }),
    ]);
    const holderByAda = new Map(holders.filter(h => h.ada).map(h => [h.ada!, h]));
    const subjectById = new Map(claimingSubjects.map(s => [s.id, s]));

    const conflicts: CandidateConflict[] = [];
    for (const c of candidates) {
        const holder = holderByAda.get(c.ada);
        const claiming = c.subjectId ? subjectById.get(c.subjectId) : undefined;
        if (!holder || !claiming || holder.subject.id === claiming.id) continue;
        // A claimant that got its own decision since is a stale claim, not an
        // actionable conflict (parity with the old claimedAda clearing).
        if (claiming.decision) continue;
        conflicts.push({
            candidateId: c.id,
            ada: c.ada,
            claimingSubject: {
                id: claiming.id, name: claiming.name, cityId: claiming.cityId,
                councilMeetingId: claiming.councilMeetingId,
                sessionDate: localCalendarDate(claiming.councilMeeting.dateTime, claiming.councilMeeting.city.timezone),
            },
            existingDecision: {
                title: holder.title,
                pdfUrl: holder.pdfUrl,
                currentSubject: holder.subject,
            },
        });
    }
    return conflicts;
}

/** What a conflict resolution actually did — a 'reassign' downgrades to a
 * rejection when the claiming subject already has a decision, and resolves to
 * 'noop' when the row was resolved concurrently. */
export type ConflictResolutionOutcome = 'reassigned' | 'dismissed' | 'noop';

/**
 * Admin resolution of a conflicting candidate. 'dismiss' rejects the claim;
 * 'reassign' moves the Decision from its current subject to the claiming one —
 * an admin action, unlike the pipeline, which never moves confirmed links.
 */
export async function applyCandidateConflictResolution(
    candidateId: string,
    resolution: 'reassign' | 'dismiss',
): Promise<ConflictResolutionOutcome> {
    const moved: string[] = [];
    const outcome = await prisma.$transaction(async (tx): Promise<ConflictResolutionOutcome> => {
        const candidate = await tx.decisionCandidate.findUnique({ where: { id: candidateId } });
        if (!candidate) throw new Error('Candidate not found');
        if (candidate.dismissedAt) return 'noop'; // resolved concurrently — nothing to do

        // An assigned row is resolvable only when it carries a counter-proposal:
        // a suggestion pointing away from its own decision's subject. Any other
        // assigned row is already resolved.
        let counterProposalOf: string | null = null;
        if (candidate.decisionId) {
            const own = await tx.decision.findUnique({
                where: { id: candidate.decisionId },
                select: { subjectId: true },
            });
            if (!own || !candidate.subjectId || own.subjectId === candidate.subjectId) return 'noop';
            counterProposalOf = own.subjectId;
        }

        // Terminal writes below are conditional on the row still being
        // unresolved: a dismissal or assignment that commits between the read
        // above and the write must win, not be overwritten.
        const unresolved = { id: candidateId, decisionId: null, dismissedAt: null };

        // Rejecting a counter-proposal restores the record to the assignment —
        // the accepted placement is the decision's own subject. Rejecting an
        // unassigned claim dismisses the candidate.
        const rejectClaim = async (): Promise<ConflictResolutionOutcome> => {
            // Guarded like the terminal writes: a resolution that committed
            // since the read above wins, and the caller hears 'noop', not a
            // false 'dismissed'.
            const written = counterProposalOf
                ? await tx.decisionCandidate.updateMany({
                    where: { id: candidateId, dismissedAt: null, decisionId: candidate.decisionId },
                    data: { subjectId: counterProposalOf, confidence: null, reasoning: null },
                })
                : await tx.decisionCandidate.updateMany({ where: unresolved, data: { dismissedAt: new Date() } });
            return written.count === 0 ? 'noop' : 'dismissed';
        };

        if (resolution === 'dismiss' || !candidate.subjectId) {
            return rejectClaim();
        }

        // Only move the decision if the claiming subject doesn't already have a
        // document. A decision the office entered with no document yet takes it,
        // as in assignCandidate (issue 1029).
        const existingOnClaiming = await tx.decision.findUnique({ where: { subjectId: candidate.subjectId }, select: { id: true, enteredById: true, pdfUrl: true } });
        const claimingEntry = existingOnClaiming && existingOnClaiming.enteredById !== null && existingOnClaiming.pdfUrl === null ? existingOnClaiming : null;
        if (existingOnClaiming && !claimingEntry) {
            return rejectClaim();
        }

        const holding = await tx.decision.findUnique({
            where: { ada: candidate.ada },
            include: { subject: { select: { cityId: true } } },
        });
        if (holding) {
            // Defensive: polls are per-city so cross-city conflicts shouldn't occur,
            // but guard against it to prevent modifying another city's data.
            if (holding.subject.cityId !== candidate.cityId) {
                throw new Error('Cannot reassign a decision that belongs to a different city');
            }
            // Delete to free the ADA unique constraint (this also releases the
            // holder's own candidate via onDelete: SetNull), then recreate on
            // the claiming subject with the candidate's reading fields.
            // The extracted rows cascade from Subject, not Decision, so drop
            // them explicitly or the old subject keeps votes and attendance
            // from a document that no longer belongs to it.
            await Promise.all(clearDecisionDerivedFacts(tx, holding.subjectId));
            // A holder that the office entered keeps its entry: only the document
            // leaves it, as in deleteDecision.
            if (holding.enteredById !== null) {
                await tx.decisionCandidate.updateMany({ where: { decisionId: holding.id }, data: { decisionId: null } });
                await tx.decision.update({
                    where: { id: holding.id },
                    data: { pdfUrl: null, ada: null, title: null, publishDate: null, protocolNumber: null, meetingDate: null, taskId: null, createdById: null },
                });
            } else {
                await tx.decision.delete({ where: { id: holding.id } });
            }
            const movedDocument = {
                ada: holding.ada,
                pdfUrl: holding.pdfUrl,
                protocolNumber: holding.protocolNumber,
                title: holding.title,
                publishDate: holding.publishDate,
                meetingDate: candidate.meetingDate ?? holding.meetingDate,
                taskId: holding.taskId,
                createdById: holding.createdById,
            };
            // The number of an entered claimant stays the office's. The number of
            // an entered holder is the office's too, not the document's.
            const documentNumber = candidate.decisionNumber ?? (holding.enteredById !== null ? null : holding.decisionNumber);
            const movedDecision = claimingEntry
                ? await tx.decision.update({ where: { id: claimingEntry.id }, data: movedDocument })
                : await tx.decision.create({ data: { subjectId: candidate.subjectId, ...movedDocument, decisionNumber: documentNumber } });
            const linkedMoved = await tx.decisionCandidate.updateMany({ where: unresolved, data: { decisionId: movedDecision.id } });
            if (linkedMoved.count === 0) throw new Error('Candidate was resolved concurrently');
            moved.push(holding.subjectId, candidate.subjectId);
            return 'reassigned';
        } else {
            // Holder vanished concurrently — plain assignment
            const document = {
                ada: candidate.ada,
                title: candidate.title,
                pdfUrl: candidate.pdfUrl,
                protocolNumber: candidate.protocolNumber,
                publishDate: candidate.publishDate,
                meetingDate: candidate.meetingDate,
            };
            const created = claimingEntry
                ? await tx.decision.update({ where: { id: claimingEntry.id }, data: document })
                : await tx.decision.create({ data: { subjectId: candidate.subjectId, ...document, decisionNumber: candidate.decisionNumber } });
            const linkedCreated = await tx.decisionCandidate.updateMany({ where: unresolved, data: { decisionId: created.id } });
            if (linkedCreated.count === 0) throw new Error('Candidate was resolved concurrently');
            moved.push(candidate.subjectId);
            return 'reassigned';
        }
    });
    if (outcome === 'reassigned') await rederiveMeetingsOfSubjects(moved);
    return outcome;
}
