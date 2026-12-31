import { partyMembersAmong, votersAt, type PickMember } from '@/lib/decisions/entryPicks';
import { phraseOutcome } from '@/lib/derivation/deriveVotes';
import type { EntryPick } from '@/lib/zod-schemas/meetingEntry';

/** An arrival or a departure at one item, with the name of the member. */
export type EnteredAt = { name: string; kind: 'ARRIVAL' | 'DEPARTURE' };

/** A member as the entry offers them: their name, and their party and place on the body on the meeting's date. */
export interface EntryMember extends PickMember {
    id: string;
    name: string;
}

/**
 * How many members of the body a roll call has present and absent. The mayor who
 * is not a member has a row too, and a line of their own in the minutes, so they
 * do not count here.
 */
export function attendanceCount(rows: ReadonlyArray<{ personId: string; status: 'PRESENT' | 'ABSENT' }>, isMember: (personId: string) => boolean): { present: number; absent: number } {
    const counted = rows.filter(row => isMember(row.personId));
    const absent = counted.filter(row => row.status === 'ABSENT').length;
    return { present: counted.length - absent, absent };
}

/** The members of a party present at an item, by name. */
export function presentMembersOf(partyId: string, present: ReadonlySet<string> | null, members: ReadonlyMap<string, EntryMember>): EntryMember[] {
    return partyMembersAmong(partyId, votersAt(present, members), members)
        .map(id => members.get(id)!)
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
    decision: { decisionNumber: string | null; summary: string | null; voteResultPhrase: string | null; enteredByOffice: boolean } | undefined,
    picks: EntryPick[],
): SavedItemEntry {
    const entered = decision?.enteredByOffice === true;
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
