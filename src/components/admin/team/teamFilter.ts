import type { GrantRole } from '@prisma/client';
import type { GrantRow } from '@/lib/db/grants';
import { GRANT_ROLES } from '@/lib/auth/rights';
import { cityOfGrant, namedScope, scopeLabel, type GrantCity } from '@/lib/auth/grantScope';
import { matchesEveryTerm, normalizeText, searchTerms } from '@/lib/utils';

/** The filters of the team list. Null means no filter; the conditions hold together. */
export type TeamFilter = {
    query: string;
    /** With its name: the menu names the city also when its last row is gone. */
    city: GrantCity | null;
    role: GrantRole | null;
};

export const NO_FILTER: TeamFilter = { query: '', city: null, role: null };

export const isFiltering = (filter: TeamFilter): boolean =>
    filter.query.trim() !== '' || filter.city !== null || filter.role !== null;

/** The scope of a role, as its row shows it. The search reads the same text. */
export type ScopeText = (row: GrantRow) => string;

/** The scope with its city: the text of the admin page. */
export const fullScopeText: ScopeText = (row) => scopeLabel(namedScope(row));

export function filterGrants(rows: readonly GrantRow[], filter: TeamFilter, scopeText: ScopeText = fullScopeText): GrantRow[] {
    const terms = searchTerms(filter.query);
    const textOf = (row: GrantRow) => normalizeText([row.user.name ?? '', row.user.email, scopeText(row)].join(' '));
    return rows.filter((row) =>
        (filter.role === null || row.role === filter.role)
        && (filter.city === null || cityOfGrant(row)?.id === filter.city.id)
        && matchesEveryTerm(textOf(row), terms));
}

/** One person of the list, with every row that names them. */
export type TeamPerson = { user: GrantRow['user']; grants: GrantRow[] };

const nameOf = ({ user }: TeamPerson) => user.name || user.email;

/** The rows by person, in the order of the names. One person can hold several roles. */
export function groupByPerson(rows: readonly GrantRow[], locale?: string): TeamPerson[] {
    const people = new Map<string, TeamPerson>();
    for (const row of rows) {
        const person = people.get(row.user.id);
        if (person) person.grants.push(row);
        else people.set(row.user.id, { user: row.user, grants: [row] });
    }
    return [...people.values()].sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
}

// Dates arrive as strings after a reload: the list is JSON then.
const endOf = (row: GrantRow) => new Date(row.revokedAt ?? row.createdAt).getTime();

/** The people of the history, and the roles of each one: what ended last comes first. */
export const latestFirst = (people: readonly TeamPerson[]): TeamPerson[] =>
    people
        .map(({ user, grants }) => ({ user, grants: [...grants].sort((a, b) => endOf(b) - endOf(a)) }))
        .sort((a, b) => endOf(b.grants[0]) - endOf(a.grants[0]));

export const countPeople = (rows: readonly GrantRow[]): number => new Set(rows.map((row) => row.user.id)).size;

/** A choice of a filter menu, with the people a click on it shows, or null when the rows are not known. The first choice (null) removes the filter. */
export type FilterChoice<T extends string> = { value: T | null; people: number | null };

/**
 * The choices of the role menu and of the city menu. A count follows the other
 * filters and not its own. Every role is a choice, also one that nobody holds;
 * a city is a choice when `everyRow` has a role in it, or while the filter names it.
 */
export function filterChoices(rows: readonly GrantRow[] | null, everyRow: readonly GrantRow[], filter: TeamFilter, locale?: string, scopeText?: ScopeText): {
    roles: FilterChoice<GrantRole>[];
    cities: { city: GrantCity | null; people: number | null }[];
} {
    const peopleWith = (change: Partial<TeamFilter>) => rows && countPeople(filterGrants(rows, { ...filter, ...change }, scopeText));
    const cities = new Map<string, GrantCity>();
    if (filter.city) cities.set(filter.city.id, filter.city);
    for (const row of everyRow) {
        const city = cityOfGrant(row);
        if (city) cities.set(city.id, city);
    }
    return {
        roles: [null, ...GRANT_ROLES].map((role) => ({ value: role, people: peopleWith({ role }) })),
        cities: [
            { city: null, people: peopleWith({ city: null }) },
            ...[...cities.values()]
                .sort((a, b) => a.name.localeCompare(b.name, locale))
                .map((city) => ({ city, people: peopleWith({ city }) })),
        ],
    };
}
