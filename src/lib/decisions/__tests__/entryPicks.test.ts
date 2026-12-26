import { expandPicks, partyMembersAmong, type PickMember } from '../entryPicks';
import { parseEntryPicks, type EntryPick } from '@/lib/zod-schemas/meetingEntry';

const members = new Map<string, PickMember>([
    ['a', { partyId: 'p1', onBody: true }],
    ['b', { partyId: 'p1', onBody: true }],
    ['c', { partyId: 'p2', onBody: true }],
    // In the party and not on the body: a document can still list them as present.
    ['d', { partyId: 'p1', onBody: false }],
]);
const party: EntryPick = { kind: 'party', partyId: 'p1', vote: 'AGAINST' };
const person = (personId: string): EntryPick => ({ kind: 'person', personId, vote: 'ABSTAIN' });
const expand = (picks: EntryPick[], present: string[] | null) => [...expandPicks(picks, present && new Set(present), members)].sort();

describe('expandPicks', () => {
    it('names the members of the party present at the item', () => {
        expect(expand([party], ['a', 'c'])).toEqual([['a', 'AGAINST']]);
        expect(expand([party], ['a', 'd'])).toEqual([['a', 'AGAINST'], ['d', 'AGAINST']]);
    });

    it('names the members of the party on the body before a roll call exists, and nobody when a roll call has them all absent', () => {
        expect(expand([party], null)).toEqual([['a', 'AGAINST'], ['b', 'AGAINST']]);
        expect(expand([party], [])).toEqual([]);
    });

    it.each([[[party, person('b')]], [[person('b'), party]]])('gives a member named alone that vote, once, in any order of the picks', picks => {
        expect(expand(picks, ['a', 'b', 'c'])).toEqual([['a', 'AGAINST'], ['b', 'ABSTAIN']]);
    });

    it('gives no vote to a member named alone who is absent, or whom the city no longer has', () => {
        expect(expand([person('b'), person('gone')], ['a', 'gone'])).toEqual([]);
        expect(expand([person('gone')], null)).toEqual([]);
    });
});

it('partyMembersAmong lists only the members of the party', () => {
    expect(partyMembersAmong('p1', ['c', 'b', 'gone'], members)).toEqual(['b']);
});

it('parseEntryPicks leaves out what is not a pick', () => {
    expect(parseEntryPicks([party, { kind: 'party' }, 'x'])).toEqual([party]);
    expect(parseEntryPicks(null)).toEqual([]);
});
