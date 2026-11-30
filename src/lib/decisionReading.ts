// Whether a linked decision was read. Pure: the derivation, the decisions table,
// the minutes and the client pages all ask this.

/**
 * Whether a reading of this version states what its page says: task v4 or later
 * stored it. The version is written and cleared together with the reading, so a
 * decision with no reading has none. A null or unparseable version is unread.
 */
export function versionStatesFacts(extractorVersion: string | null): boolean {
    return Number(extractorVersion) >= 4;
}

/** The columns of a Decision that say whether its document was read. */
export interface ReadingState { extractorVersion: string | null; pdfUrl: string | null; enteredByOffice: boolean }

/**
 * Whether a linked decision gives its subject nothing, because nobody read the
 * document: the download or the reader failed, no poll came yet, or a person
 * reset the reading. A decision read before v4 has no usable version either, and
 * its subject can still hold the votes of that time, so votes count as read.
 *
 * The votes of a decision that the office entered come from the entry, so there
 * they say nothing of the document. An entry with no document has nothing to read.
 */
export function isUnreadDecision(decision: ReadingState, hasVotes: boolean): boolean {
    if (decision.pdfUrl === null) return false;
    return !(hasVotes && !decision.enteredByOffice) && !versionStatesFacts(decision.extractorVersion);
}
