import { picksFromVotes, presentMembersOf, type EntryMember } from '../picks';

const members = new Map<string, EntryMember>([
    ['a', { id: 'a', name: 'Αλεξίου Άννα', partyId: 'p1' }],
    ['b', { id: 'b', name: 'Βλάχος Βασίλης', partyId: 'p1' }],
    ['c', { id: 'c', name: 'Γεωργίου Γιώργος', partyId: 'p2' }],
    ['d', { id: 'd', name: 'Δήμου Δήμητρα', partyId: 'p2' }],
]);

describe('picksFromVotes', () => {
    it('gives back a party when every member of it present at the item voted alike', () => {
        const picks = picksFromVotes(
            [{ personId: 'a', voteType: 'AGAINST' }, { personId: 'b', voteType: 'AGAINST' }, { personId: 'c', voteType: 'FOR' }],
            new Set(['a', 'b', 'c', 'd']), members,
        );
        expect(picks).toEqual([{ kind: 'party', partyId: 'p1', vote: 'AGAINST' }]);
    });

    it('names each member when a present member of the party voted otherwise, or when presence is unknown', () => {
        const votes = [{ personId: 'c', voteType: 'ABSTAIN' as const }];
        expect(picksFromVotes(votes, new Set(['a', 'b', 'c', 'd']), members)).toEqual([{ kind: 'person', personId: 'c', vote: 'ABSTAIN' }]);
        expect(picksFromVotes([{ personId: 'a', voteType: 'AGAINST' }, { personId: 'b', voteType: 'AGAINST' }], null, members))
            .toEqual([{ kind: 'person', personId: 'a', vote: 'AGAINST' }, { kind: 'person', personId: 'b', vote: 'AGAINST' }]);
    });

    it('counts only the members present: an absent member of the party does not break the group', () => {
        const picks = picksFromVotes([{ personId: 'c', voteType: 'PRESENT' }], new Set(['a', 'b', 'c']), members);
        expect(picks).toEqual([{ kind: 'party', partyId: 'p2', vote: 'PRESENT' }]);
    });
});

describe('presentMembersOf', () => {
    it('lists the members of the party present at the item, by name', () => {
        expect(presentMembersOf('p1', new Set(['b', 'c']), members).map(m => m.id)).toEqual(['b']);
        expect(presentMembersOf('p1', null, members).map(m => m.id)).toEqual(['a', 'b']);
    });
});
