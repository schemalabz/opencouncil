/** A Decision that carries its document. */
export type WithDocument<T extends { pdfUrl: string | null }> = T & { pdfUrl: string };

/**
 * The decision when it carries a document, else null.
 *
 * Every Decision carries one, except a decision the office entered from its
 * Draft Minutes (issue 1029) before the document is published. Such a decision
 * counts for the Πίνακας αποφάσεων, but not where a reader opens, reads or polls
 * the document: those surfaces ask here.
 */
export function withDocument<T extends { pdfUrl: string | null }>(decision: T | null | undefined): WithDocument<T> | null {
    return decision && decision.pdfUrl != null ? decision as WithDocument<T> : null;
}
