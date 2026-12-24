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

/**
 * Whether a linked decision gives its subject nothing, because nobody read the
 * document: the download or the reader failed, no poll came yet, or a person
 * reset the reading. A decision read before v4 has no usable version either, and
 * its subject can still hold the votes of that time, so votes count as read.
 */
export function isUnreadDecision(decision: { extractorVersion: string | null }, hasVotes: boolean): boolean {
    return !hasVotes && !versionStatesFacts(decision.extractorVersion);
}
