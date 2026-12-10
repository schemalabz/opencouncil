import "server-only";
import type { AdministrativeBody } from '@prisma/client';
import { revalidateAfterResponse, type Revalidation } from '@/lib/cache/afterResponse';
import { cityListTags } from '@/lib/db/cityListing';
import { getCityRealm } from '@/lib/db/cityRealm';
import { upcomingMeetingsTag } from '@/lib/db/meetings';
import { landingSubjectsTag } from '@/lib/db/subject';
import { isSecondaryBody } from '@/lib/utils/bodyTier';

type BodyRow = Pick<AdministrativeBody, 'cityId' | 'type' | 'tier'>;

/**
 * Refresh what the create or the full edit of a body changes
 * (createAdministrativeBody and editAdministrativeBody in
 * lib/db/administrativeBodies.ts, and their Direct forms). The city is the
 * city of the body row. `before` is null for a new body. A new tier moves the
 * meetings of the body, and its members, to the other tier (#829): every list
 * that reads the tier learns it now, the city's route to the public lists
 * with them. A new type changes the labels and the rules of a youth council.
 * Search reads the secondary bodies of the realm from a list under the city
 * list tags (getSecondaryBodyIdsCached).
 *
 * The refresh of the city does not wait for the realm read. When that read
 * fails, the write has committed, and a retry of the same edit moves nothing,
 * so the retry would not refresh the city.
 */
export async function revalidateAfterBodyWrite(before: BodyRow | null, after: BodyRow): Promise<void> {
    const { cityId } = before ?? after;
    const tags = [`city:${cityId}:administrativeBodies`];
    const paths: Revalidation['paths'] = [{ path: `/${cityId}/people` }];
    const moved = before !== null && (before.tier !== after.tier || before.type !== after.type);
    if (moved) {
        tags.push(`city:${cityId}:meetings`, `city:${cityId}:people`, `city:${cityId}:basic`);
        paths.push({ path: `/${cityId}`, type: 'layout' });
    }
    revalidateAfterResponse({ tags, paths });

    if (moved || (before === null && isSecondaryBody(after))) {
        const realm = await getCityRealm(cityId);
        if (realm) {
            revalidateAfterResponse({
                tags: [...cityListTags(realm), ...(moved ? [landingSubjectsTag(realm), upcomingMeetingsTag(realm)] : [])],
            });
        }
    }
}
