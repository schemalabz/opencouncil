import type { GrantRow } from '@/lib/db/grants';
import { filterChoices, filterGrants, groupByPerson, latestFirst, NO_FILTER } from '../teamFilter';

const at = new Date('2026-10-01');
const athens = { id: 'athens', name: 'Αθήνα' };
const chania = { id: 'chania', name: 'Χανιά' };

const row = (id: string, user: string, name: string | null, rest: Partial<GrantRow>): GrantRow => ({
    id, role: 'admin', status: 'active',
    realm: null, cityId: null, partyId: null, personId: null, administrativeBodyId: null,
    city: null, administrativeBody: null, party: null, person: null,
    claimedAt: null, acceptedAt: at, revokedAt: null, createdAt: at, grantedBy: null, revokedBy: null,
    user: { id: user, email: `${user}@example.com`, name, isMachine: false },
    ...rest,
});

const realm = row('realm', 'rena', 'Ρένα', { realm: 'greece' });
const city = row('city', 'maria', 'Μαρία Παπαδάκη', { cityId: 'chania', city: chania });
const body = row('body', 'maria', 'Μαρία Παπαδάκη', {
    role: 'records', administrativeBodyId: 'b1', administrativeBody: { id: 'b1', name: 'Δημοτική Επιτροπή', cityId: 'chania', city: { name: 'Χανιά' } },
});
const party = row('party', 'nikos', 'Νίκος', { partyId: 'p1', party: { id: 'p1', name: 'Παράταξη', cityId: 'athens', city: { name: 'Αθήνα' } } });
const person = row('person', 'petros', null, { personId: 'x1', person: { id: 'x1', name: 'Πέτρος Ηλιάδης', cityId: 'chania', city: { name: 'Χανιά' } } });
const invite = row('invite', 'eleni', null, { role: 'viewer', cityId: 'athens', city: athens, status: 'pending', acceptedAt: null });
const rows = [realm, city, body, party, person, invite];

const idsOf = (filter: Partial<typeof NO_FILTER>) => filterGrants(rows, { ...NO_FILTER, ...filter }).map(({ id }) => id);

describe('filterGrants', () => {
    it('keeps every row without a filter', () => {
        expect(idsOf({})).toHaveLength(rows.length);
    });

    it('finds the city itself and every scope inside it, and no realm', () => {
        expect(idsOf({ city: chania })).toEqual(['city', 'body', 'person']);
    });

    it('finds a party of the city', () => {
        expect(idsOf({ city: athens })).toEqual(['party', 'invite']);
    });

    it('searches the name, the email and the scope, without accents or case', () => {
        expect(idsOf({ query: ' μαρια ' })).toEqual(['city', 'body']);
        expect(idsOf({ query: 'ELENI@' })).toEqual(['invite']);
        expect(idsOf({ query: 'ΗΛΙΑΔΗΣ' })).toEqual(['person']);
        expect(idsOf({ query: 'επιτροπη' })).toEqual(['body']);
        expect(idsOf({ query: 'Δημοτική Επιτροπή, Χανιά' })).toEqual(['body']);
    });

    it('needs every word, in any order', () => {
        expect(idsOf({ query: 'παπαδακη μαρ' })).toEqual(['city', 'body']);
        expect(idsOf({ query: 'μαρια νικος' })).toEqual([]);
    });

    it('holds the conditions together', () => {
        expect(idsOf({ city: chania, role: 'admin', query: 'ηλιαδης' })).toEqual(['person']);
        expect(idsOf({ city: athens, role: 'records' })).toEqual([]);
    });
});

describe('groupByPerson', () => {
    it('gives each person once, by name or else by email, with the roles in the order of the rows', () => {
        const people = groupByPerson([realm, city, body, person], 'el');
        expect(people.map(({ user, grants }) => [user.id, grants.map(({ id }) => id)]))
            .toEqual([['maria', ['city', 'body']], ['rena', ['realm']], ['petros', ['person']]]);
    });
});

describe('latestFirst', () => {
    it('puts first the person whose role ended last', () => {
        const ended = (id: string, day: string) => row(id, id, id, { status: 'revoked', revokedAt: new Date(day) });
        const people = groupByPerson([ended('anna', '2026-11-02'), ended('zoe', '2026-12-05'), ended('maria', '2026-10-09')]);
        expect(latestFirst(people).map(({ user }) => user.id)).toEqual(['zoe', 'anna', 'maria']);
    });

    it('orders a person with several roles by the one that ended last', () => {
        const ended = (id: string, user: string, day: string) => row(id, user, user, { status: 'revoked', revokedAt: new Date(day) });
        const people = groupByPerson([ended('1', 'anna', '2026-10-01'), ended('2', 'anna', '2026-12-05'), ended('3', 'zoe', '2026-11-02')]);
        expect(latestFirst(people).map(({ user }) => user.id)).toEqual(['anna', 'zoe']);
    });

    it('puts first, for each person, the role that ended last', () => {
        // JSON dates, as after a reload. A row that names no end counts from its start.
        const ended = (id: string, created: string, revoked: string | null) =>
            row(id, 'anna', 'Anna', JSON.parse(JSON.stringify({ status: 'revoked', createdAt: created, revokedAt: revoked })));
        const people = groupByPerson([
            ended('newest', '2026-11-01', '2026-11-02'),
            ended('unended', '2026-10-20', null),
            ended('oldest', '2026-10-01', '2026-12-05'),
        ]);
        expect(latestFirst(people)[0].grants.map(({ id }) => id)).toEqual(['oldest', 'newest', 'unended']);
        expect(people[0].grants.map(({ id }) => id)).toEqual(['newest', 'unended', 'oldest']);
    });
});

describe('filterChoices', () => {
    const active = rows.filter(({ status }) => status === 'active');

    it('counts people and not rows, and names a role that nobody holds', () => {
        const { roles } = filterChoices(active, rows, NO_FILTER);
        expect(roles.map(({ value, people }) => [value, people]))
            .toEqual([[null, 4], ['admin', 4], ['records', 1], ['meetings', 0], ['highlights', 0], ['viewer', 0]]);
    });

    it('follows the other filters and not its own', () => {
        const { roles, cities } = filterChoices(active, rows, { ...NO_FILTER, city: chania, role: 'records' });
        expect(roles.find(({ value }) => value === 'admin')?.people).toBe(2);
        expect(cities.map(({ city: choice, people }) => [choice?.id ?? null, people])).toEqual([[null, 1], ['athens', 0], ['chania', 1]]);
    });

    it('follows the search in both menus', () => {
        const { roles, cities } = filterChoices(active, rows, { ...NO_FILTER, query: 'νικος' });
        expect(roles.find(({ value }) => value === 'admin')?.people).toBe(1);
        expect(cities.map(({ city: choice, people }) => [choice?.id ?? null, people])).toEqual([[null, 1], ['athens', 1], ['chania', 0]]);
    });

    it('keeps a city that only another tab has', () => {
        const { cities } = filterChoices([city], [city, invite], NO_FILTER);
        expect(cities).toEqual([
            { city: null, people: 1 },
            { city: athens, people: 0 },
            { city: chania, people: 1 },
        ]);
    });

    it('keeps the city of the filter when its last row is gone', () => {
        const { cities } = filterChoices([realm], [realm], { ...NO_FILTER, city: chania });
        expect(cities).toEqual([{ city: null, people: 1 }, { city: chania, people: 0 }]);
    });
});
