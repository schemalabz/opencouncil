import type { Role } from '@prisma/client';
import { formatSurnameFirst } from '@/lib/formatters/name';
import { compareNames } from '@/lib/sorting/names';
import { compareRanks } from '@/lib/sorting/people';
import { getRoleKind, getRoleTitle, isRoleActiveAt, type RoleTitles } from '@/lib/utils/roles';
import type { MinutesCommitteeComposition, MinutesCommitteeSeat } from './types';

type CompositionRole = Pick<
    Role,
    'name' | 'isHead' | 'cityId' | 'partyId' | 'administrativeBodyId' | 'electedOrder' | 'startDate' | 'endDate'
>;

interface CompositionPerson {
    id: string;
    name: string;
    roles: CompositionRole[];
}

/**
 * The full composition of a committee on a date (#1152): every person with a
 * role on the body that is active on that date. The attendance has no part in
 * it. `presidentId` and `substituteIds` come from `getMinutesData`, so that the
 * composition and the roll call agree on who presides and who is a substitute.
 */
export function buildCommitteeComposition({ people, bodyId, date, presidentId, substituteIds, titles }: {
    people: CompositionPerson[];
    bodyId: string;
    date: Date;
    presidentId: string | null;
    substituteIds: ReadonlySet<string>;
    titles: RoleTitles;
}): MinutesCommitteeComposition {
    const seats = people.flatMap(person => {
        const roles = person.roles.filter(r => r.administrativeBodyId === bodyId && isRoleActiveAt(r, date));
        if (roles.length === 0) return [];
        const orders = roles.flatMap(r => r.electedOrder ?? []);
        return [{
            personId: person.id,
            name: formatSurnameFirst(person.name),
            electedOrder: orders.length > 0 ? Math.min(...orders) : null,
        }];
    }).sort((a, b) => compareRanks(a.electedOrder, b.electedOrder) || compareNames(a.name, b.name));

    const line = (isOnLine: (personId: string) => boolean): MinutesCommitteeSeat[] => seats
        .filter(seat => seat.personId !== presidentId && isOnLine(seat.personId))
        .map(({ personId, name }) => ({ personId, name }));

    const president = people.find(person => person.id === presidentId);
    // The office of a president who is the mayor is the role of the head.
    const cityRoles = president?.roles.filter(r => isRoleActiveAt(r, date) && getRoleKind(r) === 'city') ?? [];
    const office = cityRoles.find(r => r.isHead) ?? cityRoles[0];

    return {
        president: president
            ? {
                personId: president.id,
                name: formatSurnameFirst(president.name),
                office: office ? getRoleTitle(office, titles) : null,
            }
            : null,
        regularMembers: line(personId => !substituteIds.has(personId)),
        substituteMembers: line(personId => substituteIds.has(personId)),
    };
}
