import type { VoteType } from '@prisma/client';
import { phraseOutcome } from '@/lib/derivation/deriveVotes';
import type { EnteredVote, EntryPick } from '@/lib/zod-schemas/meetingEntry';

/** A member as the entry offers them: their name and their party on the meeting's date. */
export interface EntryMember {
    id: string;
    name: string;
    partyId: string | null;
}

const ENTERED: readonly VoteType[] = ['AGAINST', 'ABSTAIN', 'PRESENT', 'DID_NOT_VOTE'];

/**
 * The office's named votes of one item, as the picks it would have made: a party
 * when every member of the party present at the item has the same vote, else
 * each member on their own. The store keeps one row per member, so this is how
 * a saved party pick comes back as one chip, and saving it again expands it
 * against the presence of that moment.
 */
export function picksFromVotes(
    votes: ReadonlyArray<{ personId: string; voteType: VoteType }>,
    present: ReadonlySet<string> | null,
    members: ReadonlyMap<string, EntryMember>,
): EntryPick[] {
    const named = votes.filter(v => ENTERED.includes(v.voteType));
    const voteOf = new Map(named.map(v => [v.personId, v.voteType as EnteredVote]));
    const picks: EntryPick[] = [];
    const grouped = new Set<string>();
    if (present) {
        const parties = [...new Set(named.map(v => members.get(v.personId)?.partyId).filter((p): p is string => !!p))];
        for (const partyId of parties) {
            const presentMembers = [...present].filter(id => members.get(id)?.partyId === partyId);
            const vote = voteOf.get(presentMembers[0]);
            if (!vote || presentMembers.some(id => voteOf.get(id) !== vote)) continue;
            picks.push({ kind: 'party', partyId, vote });
            presentMembers.forEach(id => grouped.add(id));
        }
    }
    for (const v of named) {
        if (!grouped.has(v.personId)) picks.push({ kind: 'person', personId: v.personId, vote: v.voteType as EnteredVote });
    }
    return picks;
}

/** The members of a party present at an item, by name. */
export function presentMembersOf(partyId: string, present: ReadonlySet<string> | null, members: ReadonlyMap<string, EntryMember>): EntryMember[] {
    return [...members.values()]
        .filter(m => m.partyId === partyId && (present === null || present.has(m.id)))
        .sort((a, b) => a.name.localeCompare(b.name, 'el'));
}

/** What the office says the body did with an item, in the order the form offers them. */
export const ENTRY_OUTCOMES = ['unanimous', 'majority', 'none', 'withdrawn'] as const;
export type EntryOutcome = (typeof ENTRY_OUTCOMES)[number];

/** An item as the office last saved it; `outcome` is null for an item it has not entered. */
export interface SavedItemEntry {
    number: string;
    outcome: EntryOutcome | null;
    summary: string;
    picks: EntryPick[];
}

/** The saved entry of an item, read off the subject's marks and the decision the office entered. */
export function savedItemEntry(
    subject: { withdrawn: boolean; noDecision: boolean },
    decision: { decisionNumber: string | null; summary: string | null; voteResultPhrase: string | null; enteredById: string | null } | undefined,
    picks: EntryPick[],
): SavedItemEntry {
    const entered = decision?.enteredById != null;
    const outcome: EntryOutcome | null = subject.withdrawn ? 'withdrawn'
        : subject.noDecision ? 'none'
            : entered ? (phraseOutcome(decision?.voteResultPhrase) === 'majority' ? 'majority' : 'unanimous')
                : null;
    return {
        number: entered ? decision?.decisionNumber ?? '' : '',
        outcome,
        summary: entered ? decision?.summary ?? '' : '',
        picks: outcome === 'unanimous' || outcome === 'majority' ? picks : [],
    };
}
