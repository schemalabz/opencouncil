// The shape of a city row in a listing, shared by the session path
// (cities.ts) and the service-key path (citiesAdmin.ts): the two must count
// the same things, or the same request answers differently by how it signed
// in. Not a "use server" module, so it may export values.
import "server-only";
import type { Realm } from '@prisma/client';
import { primaryMeetingWhere, primaryPresenceWhere } from '@/lib/utils/bodyTier';

/**
 * The tags of the city lists. A released meeting of a secondary body can
 * make its city public, or take that away (see PUBLIC_THROUGH_SECONDARY_WHERE,
 * #829): the lists must learn it now, not at their TTL — the map's has none.
 * The secondary bodies that search reads carry them too
 * (getSecondaryBodyIdsCached).
 */
export function cityListTags(realm: Realm): string[] {
    return ['cities:all', `realm:${realm}:cities:all`];
}

/**
 * The counts a city listing shows. The meeting count is the primary tier
 * (#829): a secondary body's meetings show only where a reader asks for them.
 * The people count is the municipality's own roster, as the people tab
 * shows it: a member of a secondary body alone is not in it.
 */
export const CITY_COUNT_SELECT = {
    select: {
        persons: { where: primaryPresenceWhere },
        parties: true,
        councilMeetings: {
            where: {
                released: true,
                ...primaryMeetingWhere,
            },
        },
    },
};

export const CITY_ORDER_BY = [
    // municipalities first, then regions, by AuthorityType declaration order (#994):
    // a picker and a list show the municipalities before the regions
    { authorityType: 'asc' as const },
    // supported > demo > pending, by CityStatus declaration order
    { status: 'desc' as const },
    { name: 'asc' as const },
];
