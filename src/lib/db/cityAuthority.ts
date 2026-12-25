// Server-only, and not part of the "use server" cities.ts: this stays off the
// Server Action surface.
import "server-only";
import type { Realm } from '@prisma/client';
import prisma from "@/lib/db/prisma";
import { cityAuthoritySelect, type CityAuthority } from "@/lib/db/types";

/**
 * The cities of `cityIds` that belong to `realm`, each with its kind of
 * authority, in no particular order. An id from another realm, or an id that
 * does not exist, has no entry: this caps a city filter to a realm as
 * `filterCityIdsByRealm` does, and gives the kind in the same read.
 */
export async function getCityAuthoritiesInRealm(cityIds: string[], realm: Realm): Promise<CityAuthority[]> {
    if (cityIds.length === 0) return [];
    return prisma.city.findMany({
        where: { id: { in: cityIds }, realm },
        select: cityAuthoritySelect,
    });
}
