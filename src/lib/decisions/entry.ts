import type { Prisma } from '@prisma/client';
import { withDocument } from './document';

/**
 * What an item holds of the office's entry of its Draft Minutes (issue 1029),
 * and what the office can enter. The server and the page ask here, so the page
 * offers what the server saves.
 */

/** The columns of a Decision that the rules below read. */
export const decisionEntrySelect = { enteredByOffice: true, pdfUrl: true } satisfies Prisma.DecisionSelect;

/** The columns that say what number the document of a decision has. */
export const documentNumberSelect = {
    decisionNumber: true, decisionNumberSetByOffice: true, extraction: true, candidate: { select: { decisionNumber: true } },
} satisfies Prisma.DecisionSelect;

type DocumentNumberState = Prisma.DecisionGetPayload<{ select: typeof documentNumberSelect }>;
type DecisionEntryState = Prisma.DecisionGetPayload<{ select: typeof decisionEntrySelect }>;
type SubjectEntryState = Prisma.SubjectGetPayload<{ select: { withdrawn: true; noDecision: true; withdrawnOrNoDecisionSetByOffice: true } }>;

/** A text that the stored reading of a document holds, or null. */
export function readingText(extraction: unknown, key: 'decisionNumber' | 'summary' | 'voteResult'): string | null {
    const value = extraction !== null && typeof extraction === 'object' ? (extraction as Record<string, unknown>)[key] : null;
    return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * The number of the document of a decision. The column holds it, unless the
 * office typed a number there: then the reading has it, or, before a reading,
 * the candidate that the document came from.
 */
export function documentNumberOf(decision: DocumentNumberState): string | null {
    return (decision.decisionNumberSetByOffice ? null : decision.decisionNumber)
        ?? readingText(decision.extraction, 'decisionNumber')
        ?? decision.candidate?.decisionNumber
        ?? null;
}

/** The office entered the decision, and no document is linked to it yet: it takes one, and nothing is replaced. */
export function isEntryWithoutDocument(decision: DecisionEntryState | null | undefined): boolean {
    return decision != null && decision.enteredByOffice && withDocument(decision) === null;
}

/** The decision is the office's entry and nothing else: no document is linked, and no reading of one is kept. */
export function isOnlyEntry(decision: DecisionEntryState & { extraction: unknown }): boolean {
    return isEntryWithoutDocument(decision) && decision.extraction == null;
}

/**
 * The item holds something that the office entered: its decision, or a withdrawn
 * or no-decision mark. The office's mark counts only while the item is withdrawn
 * or without a decision: an undo of the entry leaves it set, against a re-run.
 */
export function holdsEntry(subject: SubjectEntryState, decision: Pick<DecisionEntryState, 'enteredByOffice'> | null | undefined): boolean {
    return decision?.enteredByOffice === true
        || ((subject.withdrawn || subject.noDecision) && subject.withdrawnOrNoDecisionSetByOffice);
}

/** The office fills an item that has no document, and changes an item that holds its entry. Any other item is the document's. */
export function canEnterItem(subject: SubjectEntryState, decision: DecisionEntryState | null | undefined): boolean {
    return withDocument(decision) === null || holdsEntry(subject, decision);
}
