import { presentMembersOf, type EntryMember } from '../picks';

const members = new Map<string, EntryMember>([
    ['a', { id: 'a', name: 'Αλεξίου Άννα', partyId: 'p1', onBody: true }],
    ['b', { id: 'b', name: 'Βλάχος Βασίλης', partyId: 'p1', onBody: true }],
    ['c', { id: 'c', name: 'Γεωργίου Γιώργος', partyId: 'p2', onBody: true }],
    ['d', { id: 'd', name: 'Δήμου Δήμητρα', partyId: 'p2', onBody: true }],
]);

describe('presentMembersOf', () => {
    it('lists the members of the party present at the item, by name', () => {
        expect(presentMembersOf('p1', new Set(['b', 'c']), members).map(m => m.id)).toEqual(['b']);
        expect(presentMembersOf('p1', null, members).map(m => m.id)).toEqual(['a', 'b']);
    });
});
