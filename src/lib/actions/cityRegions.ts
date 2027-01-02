"use server";

import { isUserAuthorizedToEdit } from '@/lib/auth';
import { getCityRealm } from '@/lib/db/cityRealm';
import { listRegionsOfRealm, type RegionOption } from '@/lib/db/cityRegion';
import { entityIdSchema } from '@/lib/zod-schemas/user';

/**
 * The regions that the city form offers for a municipality: the regions of
 * its realm, with the ones that are not public yet. Only an editor of the
 * city gets the list. Any other caller gets an empty list.
 */
export async function getRegionOptionsForCity(cityId: string): Promise<RegionOption[]> {
    if (!entityIdSchema.safeParse(cityId).success || !(await isUserAuthorizedToEdit({ cityId }))) return [];
    const realm = await getCityRealm(cityId);
    return realm ? listRegionsOfRealm(realm) : [];
}
