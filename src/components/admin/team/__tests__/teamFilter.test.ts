import type { GrantRow } from '@/lib/db/grants';
import { filterChoices, filterGrants, fullScopeText, groupByPerson, latestFirst, NO_FILTER, peopleAbove, superAdminRow, type TeamFilter, type TeamRow } from '../teamFilter';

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
// Μαρία also holds two roles in Χανιά.
const superadmins = [
    superAdminRow({ id: 'zoe', name: 'Ζωή', email: 'zoe@example.com' }),
    superAdminRow({ id: 'maria', name: 'Μαρία Παπαδάκη', email: 'maria@example.com' }),
];

const scopeText = (row: TeamRow) => (row.role === 'superadmin' ? 'Όλη η πλατφόρμα' : fullScopeText(row));
const idsOf = (filter: Partial<TeamFilter>, of: TeamRow[] = rows) => filterGrants(of, { ...NO_FILTER, ...filter }, scopeText).map(({ id }) => id);
const choicesOf = (active: TeamRow[], every: TeamRow[], filter: TeamFilter) => filterChoices(active, every, filter, 'el', scopeText);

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
        const { roles } = choicesOf(active, rows, NO_FILTER);
        expect(roles.map(({ value, people }) => [value, people]))
            .toEqual([[null, 4], ['admin', 4], ['records', 1], ['meetings', 0], ['highlights', 0], ['viewer', 0]]);
    });

    it('follows the other filters and not its own', () => {
        const { roles, cities } = choicesOf(active, rows, { ...NO_FILTER, city: chania, role: 'records' });
        expect(roles.find(({ value }) => value === 'admin')?.people).toBe(2);
        expect(cities.map(({ city: choice, people }) => [choice?.id ?? null, people])).toEqual([[null, 1], ['athens', 0], ['chania', 1]]);
    });

    it('follows the search in both menus', () => {
        const { roles, cities } = choicesOf(active, rows, { ...NO_FILTER, query: 'νικος' });
        expect(roles.find(({ value }) => value === 'admin')?.people).toBe(1);
        expect(cities.map(({ city: choice, people }) => [choice?.id ?? null, people])).toEqual([[null, 1], ['athens', 1], ['chania', 0]]);
    });

    it('keeps a city that only another tab has', () => {
        const { cities } = choicesOf([city], [city, invite], NO_FILTER);
        expect(cities).toEqual([
            { city: null, people: 1 },
            { city: athens, people: 0 },
            { city: chania, people: 1 },
        ]);
    });

    it('keeps the city of the filter when its last row is gone', () => {
        const { cities } = choicesOf([realm], [realm], { ...NO_FILTER, city: chania });
        expect(cities).toEqual([{ city: null, people: 1 }, { city: chania, people: 0 }]);
    });
});

describe('superadmins', () => {
    const active = rows.filter(({ status }) => status === 'active');
    const all = [...superadmins, ...active];

    it('are found by their role, their name and their scope', () => {
        expect(idsOf({ role: 'superadmin' }, all)).toEqual(['superadmin:zoe', 'superadmin:maria']);
        expect(idsOf({ query: 'ζωη' }, all)).toEqual(['superadmin:zoe']);
        expect(idsOf({ query: 'πλατφορμα' }, all)).toEqual(['superadmin:zoe', 'superadmin:maria']);
    });

    it('are not in the list of a city, which keeps the role that one of them holds there', () => {
        expect(idsOf({ city: chania }, all)).toEqual(['city', 'body', 'person']);
    });

    it('are in the list of a city when the role filter asks for them', () => {
        expect(idsOf({ city: chania, role: 'superadmin' }, all)).toEqual(['superadmin:zoe', 'superadmin:maria']);
        expect(idsOf({ city: athens, role: 'superadmin', query: 'ζωη' }, all)).toEqual(['superadmin:zoe']);
        const { roles } = choicesOf(all, all, { ...NO_FILTER, city: chania });
        expect(roles.slice(0, 3).map(({ value, people }) => [value, people])).toEqual([[null, 2], ['superadmin', 2], ['admin', 2]]);
    });

    it('have one entry with their other roles, the flag first', () => {
        const maria = groupByPerson(all, 'el').filter(({ user }) => user.id === 'maria');
        expect(maria.map(({ grants }) => grants.map(({ id }) => id))).toEqual([['superadmin:maria', 'city', 'body']]);
    });

    it('are the first choice of the role menu, and none when the page has none', () => {
        const { roles, cities } = choicesOf(all, all, NO_FILTER);
        expect(roles.slice(0, 3).map(({ value, people }) => [value, people])).toEqual([[null, 5], ['superadmin', 2], ['admin', 4]]);
        expect(cities.map(({ city: choice, people }) => [choice?.id ?? null, people])).toEqual([[null, 5], ['athens', 1], ['chania', 2]]);
        expect(choicesOf(active, rows, NO_FILTER).roles.map(({ value }) => value)).not.toContain('superadmin');
    });

    it('stay a choice of the role menu on a tab that has none', () => {
        const { roles } = choicesOf([invite], [...superadmins, invite], NO_FILTER);
        expect(roles[1]).toEqual({ value: 'superadmin', people: 0 });
    });
});

describe('peopleAbove', () => {
    const idsAbove = (of: TeamRow[], where: Parameters<typeof peopleAbove>[1], role: TeamFilter['role'] = null, query = '') =>
        peopleAbove(of, where, { query, role }, scopeText, 'el').map(({ user, grants }) => [user.id, grants.length]);
    const both = row('both', 'zoe', 'Ζωή', { realm: 'greece' });

    it('names the superadmins and the active roles on the realm of the city', () => {
        const waiting = row('waiting', 'nina', 'Νίνα', { realm: 'greece', status: 'pending', acceptedAt: null });
        const elsewhere = row('elsewhere', 'luc', 'Luc', { realm: 'france' });
        expect(idsAbove([...superadmins, ...rows, waiting, elsewhere], 'greece')).toEqual([['zoe', 1], ['maria', 1], ['rena', 1]]);
    });

    it('names a superadmin with a role on the realm once', () => {
        expect(idsAbove([...superadmins, both], 'greece')).toEqual([['zoe', 2], ['maria', 1]]);
    });

    it('leaves out a superadmin with a role on the realm when the list of the city shows the superadmins', () => {
        const all = [...superadmins, realm, both];
        expect(idsOf({ city: chania, role: 'superadmin' }, all)).toEqual(['superadmin:zoe', 'superadmin:maria']);
        expect(idsAbove(all, 'greece', 'superadmin')).toEqual([['rena', 1]]);
    });

    it('keeps the superadmins under every other choice of the role menu', () => {
        expect(idsAbove([...superadmins, realm, both], 'greece', 'admin')).toEqual([['zoe', 2], ['maria', 1], ['rena', 1]]);
    });

    it('keeps who the search finds, by the text of the list, with every role above the city', () => {
        const all = [...superadmins, realm, both];
        expect(idsAbove(all, 'greece', null, ' ΡΕΝΑ ')).toEqual([['rena', 1]]);
        expect(idsAbove(all, 'greece', null, 'maria@')).toEqual([['maria', 1]]);
        expect(idsAbove(all, 'greece', null, 'πλατφορμα ζωη')).toEqual([['zoe', 2]]);
        expect(idsAbove(all, 'greece', null, 'eleni')).toEqual([]);
        expect(idsAbove(all, 'greece', 'superadmin', 'ζωη')).toEqual([]);
    });

    it('names no role on a realm when the realm of the city is not known', () => {
        expect(idsAbove([realm, city], undefined)).toEqual([]);
    });
});
