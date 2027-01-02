import "server-only";
import type { City, Prisma } from '@prisma/client';
import prisma from './prisma';
import { BadRequestError } from '@/lib/api/errors';
import { isRegion } from '@/lib/utils/authority';

/**
 * `City.regionId` links a municipality to its region. The database holds two
 * of the rules: the foreign key, and the check constraint that only a
 * municipality has a value. A check constraint cannot read another row, so
 * the rules about the target are here, and every writer of a city calls
 * `assertRegionLinkAllowed` in the transaction of its write.
 */

const regionOptionSelect = { id: true, name: true, name_municipality: true } satisfies Prisma.CitySelect;
export type RegionOption = Prisma.CityGetPayload<{ select: typeof regionOptionSelect }>;

/** The regions that a municipality of `realm` can be part of, for the city form. */
export async function listRegionsOfRealm(realm: City['realm']): Promise<RegionOption[]> {
    return prisma.city.findMany({
        where: { realm, authorityType: 'region' },
        select: regionOptionSelect,
        orderBy: { name: 'asc' },
    });
}

/**
 * Refuses a `regionId` that breaks a rule: the city is a region, the target
 * does not exist, the target is not a region, or the target is in another
 * realm. `null` clears the link and always passes, and so does a write that
 * names no `regionId`.
 *
 * Throws a `BadRequestError`, so the form shows the text under the save and
 * the MCP tool returns it as its error text.
 */
export async function assertRegionLinkAllowed(
    city: Pick<City, 'authorityType' | 'realm'>,
    regionId: string | null | undefined,
    db: Prisma.TransactionClient = prisma,
): Promise<void> {
    if (regionId == null) return;
    if (isRegion(city)) {
        throw new BadRequestError('A region cannot be part of a region: only a municipality has a regionId. Nothing was saved.');
    }
    const target = await db.city.findUnique({ where: { id: regionId }, select: { authorityType: true, realm: true } });
    if (!target) {
        throw new BadRequestError(`No city has the id "${regionId}". The regionId must be the id of a region. Nothing was saved.`);
    }
    if (!isRegion(target)) {
        throw new BadRequestError(`"${regionId}" is a municipality. The regionId must be the id of a region. Nothing was saved.`);
    }
    if (target.realm !== city.realm) {
        throw new BadRequestError(`The region "${regionId}" is in the realm ${target.realm}, and the city is in ${city.realm}. Nothing was saved.`);
    }
}

const notificationRegionSelect = {
    id: true,
    name: true,
    name_en: true,
    name_municipality: true,
    name_municipality_en: true,
} satisfies Prisma.CitySelect;
export type NotificationRegion = Prisma.CityGetPayload<{ select: typeof notificationRegionSelect }>;

/**
 * For each municipality among `cityIds`, the region whose notifications its
 * readers can also receive. A municipality with no such region has no entry.
 * This is the one place that holds the rule: the city is a municipality that
 * supports notifications, its region is a region that supports them, and both
 * are in one realm, so a stale link never crosses a tenant. A reader who
 * follows only a body of a municipality without notifications has no places
 * and no topics to give a region, and gets no offer.
 *
 * The signup page and the profile read it to show the offer. The writers read
 * it again inside their transaction (`db`): the client names no region.
 */
export async function getNotificationRegionsOf(
    cityIds: string[],
    db: Prisma.TransactionClient = prisma,
): Promise<Map<string, NotificationRegion>> {
    if (cityIds.length === 0) return new Map();
    const cities = await db.city.findMany({
        where: {
            id: { in: cityIds },
            authorityType: 'municipality',
            supportsNotifications: true,
            region: { authorityType: 'region', supportsNotifications: true },
        },
        select: { id: true, realm: true, region: { select: { ...notificationRegionSelect, realm: true } } },
    });
    const regions = new Map<string, NotificationRegion>();
    for (const { id, realm, region } of cities) {
        if (!region) continue;
        const { realm: regionRealm, ...fields } = region;
        if (regionRealm === realm) regions.set(id, fields);
    }
    return regions;
}

/** The region of one municipality by the rule of `getNotificationRegionsOf`, or null. */
export async function getNotificationRegionOf(
    cityId: string,
    db: Prisma.TransactionClient = prisma,
): Promise<NotificationRegion | null> {
    return (await getNotificationRegionsOf([cityId], db)).get(cityId) ?? null;
}
