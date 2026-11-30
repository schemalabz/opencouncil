import type { Role } from '@prisma/client';
import { getActivePartyRole } from '@/lib/utils/roles';
import type { EnteredVote, EntryPick } from '@/lib/zod-schemas/meetingEntry';

/**
 * Whom the office's picks name at an item (issue 1029). The entry stores the
 * picks, not the members, so the derivation, the preview of the form and the
 * πίνακας ask here, and the names follow the attendance and the order of the items.
 */

/** A person as a pick can name them, on the meeting's date. */
export interface PickMember {
    partyId: string | null;
    /** They hold a role on the body of the meeting. */
    onBody: boolean;
}

/** The party of a member on a date: one party at most, so one party pick at most names them. */
export function partyRoleOnDate<T extends Role>(roles: T[], date: Date): T | null {
    return getActivePartyRole(roles, undefined, date);
}

/** Who can have a vote at an item: the people present, or the members of the body while `present` is null (no roll call yet). */
export function votersAt(present: ReadonlySet<string> | null, members: ReadonlyMap<string, PickMember>): ReadonlySet<string> {
    return new Set([...members].filter(([id, member]) => (present === null ? member.onBody : present.has(id))).map(([id]) => id));
}

/** The members of a party among the people present at an item. */
export function partyMembersAmong(partyId: string, voters: Iterable<string>, members: ReadonlyMap<string, { partyId: string | null }>): string[] {
    return [...voters].filter(id => members.get(id)?.partyId === partyId);
}

/**
 * The vote of each member that the picks name at an item. A member named alone
 * keeps that vote over the vote of the party. A person who is not among the
 * voters has no vote, also when named alone.
 */
export function expandPicks(picks: readonly EntryPick[], present: ReadonlySet<string> | null, members: ReadonlyMap<string, PickMember>): Map<string, EnteredVote> {
    const voters = votersAt(present, members);
    const votes = new Map<string, EnteredVote>();
    for (const pick of picks) {
        if (pick.kind === 'party') for (const id of partyMembersAmong(pick.partyId, voters, members)) votes.set(id, pick.vote);
    }
    for (const pick of picks) {
        if (pick.kind === 'person' && voters.has(pick.personId)) votes.set(pick.personId, pick.vote);
    }
    return votes;
}
