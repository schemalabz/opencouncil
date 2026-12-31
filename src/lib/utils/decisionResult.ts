import type { VoteType } from '@prisma/client';
import { calculateVoteResult } from '@/lib/utils/votes';
import type { PhraseOutcome } from '@/lib/derivation/deriveVotes';

/** What the Αποτέλεσμα column says about one row. */
export type ResultKey = 'withdrawn' | 'noDecision' | 'unanimous' | 'majority' | 'rejected' | 'none' | 'unread' | 'noVote';

export interface ResultInput {
    withdrawn: boolean;
    /** The office marked that the body took no decision on the item. */
    noDecision?: boolean;
    hasDecision: boolean;
    /** Nobody read the linked decision (`isUnreadDecision`). */
    unread: boolean;
    votes: ReadonlyArray<{ voteType: VoteType }>;
}

/**
 * The one word a posted Πίνακας αποφάσεων puts beside an item.
 *
 * The counts stay out of the word: a clerk reading down the column wants
 * "Ομόφωνα", and the numbers come back beside it when the row is hovered.
 * `none`, `unread` and `noVote` are three different facts — nothing is linked
 * yet, a decision that nobody read, and a decision whose document records no
 * vote. The last two explain themselves: an unread decision must never say that
 * its document records no vote.
 */
export function resultKey(input: ResultInput): ResultKey {
    if (input.withdrawn) return 'withdrawn';
    if (input.noDecision) return 'noDecision';
    if (!input.hasDecision) return 'none';
    if (input.unread) return 'unread';
    const result = calculateVoteResult(input.votes.map(v => ({ voteType: v.voteType })));
    if (result.totalVotes === 0) return 'noVote';
    if (result.isUnanimous) return 'unanimous';
    return result.passed ? 'majority' : 'rejected';
}

type EntryVote = { voteType: VoteType; personId?: string };

/**
 * The result of an item that the office entered, and the votes it is counted
 * from (issue 1029). The Πίνακας and the preview of the form both ask here.
 *
 * Presence decides, not the FOR rows: with every present member κατά or λευκό
 * there is no FOR row either. While nobody is known to be present, the result is
 * the one the office chose. After that the votes give it, and a present member
 * with no vote counts as FOR: the form holds only the named votes, and so do the
 * rows of a meeting whose derivation was refused (`derivationSkipIssue`).
 *
 * `votes` is null with the result the office chose: nobody knows yet how many
 * voted FOR, so there is nothing to count.
 */
export function entryResult({ chosen, votes, present }: {
    chosen: PhraseOutcome | null;
    votes: ReadonlyArray<EntryVote>;
    /** Null or empty while no roll call says who was present at the item. */
    present: ReadonlySet<string> | null;
}): { result: ResultKey; votes: EntryVote[] | null } {
    const presenceKnown = present !== null && present.size > 0;
    // A FOR row comes only from a roll call, so it also shows that there was one.
    if (!presenceKnown && chosen !== null && !votes.some(v => v.voteType === 'FOR')) return { result: chosen, votes: null };
    const voted = votes.filter(v => v.personId === undefined || present?.has(v.personId)).length;
    const unnamed = presenceKnown ? Math.max(0, present.size - voted) : 0;
    const counted = [...votes, ...Array.from({ length: unnamed }, (): EntryVote => ({ voteType: 'FOR' }))];
    return { result: resultKey({ withdrawn: false, hasDecision: true, unread: false, votes: counted }), votes: counted };
}

/**
 * Whether a recorded vote stands behind the word — the rows that have counts
 * to reveal. The other results show a dash, a note or a withdrawal, and
 * {@link voteCountsPhrase} would print "0 υπέρ" for them.
 */
export function hasRecordedVote(result: ResultKey): boolean {
    return result === 'unanimous' || result === 'majority' || result === 'rejected';
}
