import type { Party, Role, VoteType } from '@prisma/client';
import { partyMembersAmong, partyRoleOnDate } from '@/lib/decisions/entryPicks';

/** A member as the Πίνακας names them: their name and the party they belonged to on the meeting's date. */
export interface TableVoter {
    name: string;
    /** The surname, for a party's parenthesis («κ.κ. Καραβίδας, Μπαρμπέρης»). */
    surname: string;
    partyId: string | null;
    partyName: string | null;
}

/** Each person as the Πίνακας names them, by id, with their party on the meeting's date. */
export function tableVoters(people: ReadonlyArray<{
    id: string;
    name: string;
    name_short: string;
    roles: (Role & { party?: Pick<Party, 'id' | 'name'> | null })[];
}>, date: Date): Map<string, TableVoter> {
    return new Map(people.map(person => {
        const party = partyRoleOnDate(person.roles, date)?.party ?? null;
        return [person.id, { name: person.name, surname: surnameOf(person.name_short, person.name), partyId: party?.id ?? null, partyName: party?.name ?? null }];
    }));
}

/** One line under a vote: a whole party, or one member with their party. */
export type NamedVoteEntry =
    | { kind: 'party'; partyName: string; surnames: string[] }
    | { kind: 'person'; name: string; partyName: string | null };

export type NamedVote = Exclude<VoteType, 'FOR'>;

export interface NamedVoteGroup { vote: NamedVote; entries: NamedVoteEntry[] }

/** The order the Zografou tables print the votes in. */
const NAMED_ORDER: NamedVote[] = ['AGAINST', 'ABSTAIN', 'PRESENT', 'DID_NOT_VOTE'];

/**
 * The members who did not vote FOR, as the Πίνακας names them (issue 1029):
 * one group for each vote, in the order κατά, λευκό, παρών, αποχή.
 *
 * On a council, a party comes first, with the surnames of its members in a
 * parenthesis, when every member of the party who was present at the item voted
 * the same way («Λαϊκή Συσπείρωση Ζωγράφου (κ.κ. Καραβίδας, Μπαρμπέρης)»). A
 * member who voted otherwise than their party is named on their own, with the
 * party («Λάππας Βασίλειος (Συμμαχία Δημιουργίας)»). On a committee, and
 * wherever the members present are not known, every member is named on their
 * own.
 */
export function namedVoteGroups(
    votes: ReadonlyArray<{ personId?: string; voteType: VoteType }>,
    present: ReadonlySet<string> | null,
    voters: ReadonlyMap<string, TableVoter>,
    groupByParty: boolean,
): NamedVoteGroup[] {
    const voteOf = new Map(votes.flatMap(v => (v.personId ? [[v.personId, v.voteType] as const] : [])));
    const groups: NamedVoteGroup[] = [];
    for (const vote of NAMED_ORDER) {
        const ids = [...voteOf].filter(([, v]) => v === vote).map(([id]) => id).filter(id => voters.has(id));
        if (ids.length === 0) continue;
        const entries: NamedVoteEntry[] = [];
        const grouped = new Set<string>();
        if (groupByParty && present) {
            const parties = [...new Set(ids.map(id => voters.get(id)!.partyId).filter((p): p is string => p !== null))];
            for (const partyId of parties) {
                const presentMembers = partyMembersAmong(partyId, present, voters);
                if (presentMembers.length === 0 || !presentMembers.every(id => voteOf.get(id) === vote)) continue;
                const members = presentMembers.map(id => voters.get(id)!).sort(byName);
                entries.push({ kind: 'party', partyName: members[0].partyName ?? '', surnames: members.map(m => m.surname) });
                presentMembers.forEach(id => grouped.add(id));
            }
        }
        for (const voter of ids.filter(id => !grouped.has(id)).map(id => voters.get(id)!).sort(byName)) {
            entries.push({ kind: 'person', name: voter.name, partyName: voter.partyName });
        }
        groups.push({ vote, entries });
    }
    return groups;
}

const byName = (a: TableVoter, b: TableVoter) => a.name.localeCompare(b.name, 'el');

/**
 * The surname from a short name as the roster writes it («Ν. Καραβίδας» →
 * «Καραβίδας»): the words that are not an initial. The full name when nothing
 * is left.
 */
function surnameOf(shortName: string | null | undefined, name: string): string {
    const words = (shortName || name).split(/\s+/).filter(Boolean);
    const rest = words.filter(w => !/^\p{L}{1,4}\.$/u.test(w));
    return rest.length > 0 ? rest.join(' ') : name;
}
