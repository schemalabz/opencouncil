import type { GrantRole, Realm } from '@prisma/client';
import type { GrantRow } from '@/lib/db/grants';
import { GRANT_ROLES } from '@/lib/auth/rights';
import { cityOfGrant, namedScope, scopeLabel, type GrantCity } from '@/lib/auth/grantScope';
import { matchesEveryTerm, normalizeText, searchTerms } from '@/lib/utils';

/** What the list shows of an account. */
export type TeamUser = Pick<GrantRow['user'], 'id' | 'name' | 'email'>;

/** A superadmin holds a flag on the account and no grant. The list shows the flag as one more role, with no date and nothing to revoke. */
export type SuperAdminRow = { id: string; role: 'superadmin'; status: 'active'; user: TeamUser };

/** One role of the list. */
export type TeamRow = GrantRow | SuperAdminRow;
export type TeamRole = TeamRow['role'];

export const superAdminRow = (user: TeamUser): SuperAdminRow => ({ id: `superadmin:${user.id}`, role: 'superadmin', status: 'active', user });

/** The filters of the team list. Null means no filter; the conditions hold together. */
export type TeamFilter = {
    query: string;
    /** With its name: the menu names the city also when its last row is gone. */
    city: GrantCity | null;
    role: TeamRole | null;
};

export const NO_FILTER: TeamFilter = { query: '', city: null, role: null };

export const isFiltering = (filter: TeamFilter): boolean =>
    filter.query.trim() !== '' || filter.city !== null || filter.role !== null;

/** The scope of a role, as its row shows it. The search reads the same text. */
export type ScopeText = (row: TeamRow) => string;

/** The scope with its city: the text of the admin page. */
export const fullScopeText = (row: GrantRow): string => scopeLabel(namedScope(row));

/** Whether the search finds a row: by the name, the email or the scope. */
function searchMatcher(query: string, scopeText: ScopeText): (row: TeamRow) => boolean {
    const terms = searchTerms(query);
    return (row) => matchesEveryTerm(normalizeText([row.user.name ?? '', row.user.email, scopeText(row)].join(' ')), terms);
}

/**
 * A superadmin has access to every city and no role in one. The list of a city
 * leaves them out, until the role filter asks for them. `peopleAbove` names them
 * while the list does not.
 */
const cityListsSuperAdmins = (role: TeamFilter['role']): boolean => role === 'superadmin';

export function filterGrants(rows: readonly TeamRow[], filter: TeamFilter, scopeText: ScopeText): TeamRow[] {
    const matches = searchMatcher(filter.query, scopeText);
    return rows.filter((row) =>
        (filter.role === null || row.role === filter.role)
        && (filter.city === null || (row.role === 'superadmin' ? cityListsSuperAdmins(filter.role) : cityOfGrant(row)?.id === filter.city.id))
        && matches(row));
}

/** One person of the list, with every row that names them. */
export type TeamPerson = { user: TeamUser; grants: TeamRow[] };

export const nameOf = ({ user }: { user: TeamUser }): string => user.name || user.email;

/** The rows by person, in the order of the names. One person can hold several roles. */
export function groupByPerson(rows: readonly TeamRow[], locale?: string): TeamPerson[] {
    const people = new Map<string, TeamPerson>();
    for (const row of rows) {
        const person = people.get(row.user.id);
        if (person) person.grants.push(row);
        else people.set(row.user.id, { user: row.user, grants: [row] });
    }
    return [...people.values()].sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
}

// Dates arrive as strings after a reload: the list is JSON then.
const endOf = (row: TeamRow) => (row.role === 'superadmin' ? 0 : new Date(row.revokedAt ?? row.createdAt).getTime());

/** The people of the history, and the roles of each one: what ended last comes first. */
export const latestFirst = (people: readonly TeamPerson[]): TeamPerson[] =>
    people
        .map(({ user, grants }) => ({ user, grants: [...grants].sort((a, b) => endOf(b) - endOf(a)) }))
        .sort((a, b) => endOf(b.grants[0]) - endOf(a.grants[0]));

export const countPeople = (rows: readonly TeamRow[]): number => new Set(rows.map((row) => row.user.id)).size;

export const holdsSuperAdmin = ({ grants }: TeamPerson): boolean => grants.some(({ role }) => role === 'superadmin');

/**
 * The people whose access comes from above a city: the superadmins, and who holds
 * a role on its whole realm. A search keeps who it finds, with all of these roles.
 * When the list of the city shows the superadmins, each of them is left out with
 * every role they hold.
 */
export function peopleAbove(rows: readonly TeamRow[], realm: Realm | undefined, { query, role }: Pick<TeamFilter, 'query' | 'role'>, scopeText: ScopeText, locale?: string): TeamPerson[] {
    const above = rows.filter((row) => row.role === 'superadmin' || (row.status === 'active' && row.realm !== null && row.realm === realm));
    const matches = searchMatcher(query, scopeText);
    const people = groupByPerson(above, locale).filter(({ grants }) => grants.some(matches));
    return cityListsSuperAdmins(role) ? people.filter((person) => !holdsSuperAdmin(person)) : people;
}

/** A choice of a filter menu, with the people a click on it shows, or null when the rows are not known. The first choice (null) removes the filter. */
export type FilterChoice<T extends string> = { value: T | null; people: number | null };

/**
 * The choices of the role menu and of the city menu. A count follows the other
 * filters and not its own. Every role is a choice, also one that nobody holds.
 * The superadmin is one when `everyRow` names any: only a superadmin gets them.
 * A city is a choice when `everyRow` has a role in it, or while the filter names it.
 */
export function filterChoices(rows: readonly TeamRow[] | null, everyRow: readonly TeamRow[], filter: TeamFilter, locale: string | undefined, scopeText: ScopeText): {
    roles: FilterChoice<TeamRole>[];
    cities: { city: GrantCity | null; people: number | null }[];
} {
    const peopleWith = (change: Partial<TeamFilter>) => rows && countPeople(filterGrants(rows, { ...filter, ...change }, scopeText));
    const cities = new Map<string, GrantCity>();
    if (filter.city) cities.set(filter.city.id, filter.city);
    for (const row of everyRow) {
        const city = row.role === 'superadmin' ? null : cityOfGrant(row);
        if (city) cities.set(city.id, city);
    }
    const roles: TeamRole[] = everyRow.some((row) => row.role === 'superadmin') ? ['superadmin', ...GRANT_ROLES] : [...GRANT_ROLES];
    return {
        roles: [null, ...roles].map((role) => ({ value: role, people: peopleWith({ role }) })),
        cities: [
            { city: null, people: peopleWith({ city: null }) },
            ...[...cities.values()]
                .sort((a, b) => a.name.localeCompare(b.name, locale))
                .map((city) => ({ city, people: peopleWith({ city }) })),
        ],
    };
}
