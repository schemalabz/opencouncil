import "server-only";
import type { City } from '@prisma/client';
import { revalidateAfterResponse } from '@/lib/cache/afterResponse';
import { cityListTags } from '@/lib/db/cityListing';
import { upcomingMeetingsTag } from '@/lib/db/meetings';
import { landingSubjectsTag } from '@/lib/db/subject';

/**
 * Refresh what an edit of a city changes: the PUT route of a city (the admin
 * form) and update_city of the MCP. `city` is the row after the write, so a
 * realm change refreshes the new realm. The landing subjects and the upcoming
 * meetings of the realm carry the name, the time zone and the logo of the
 * city. A change of boundary, status or realm also changes which city holds a
 * location (getCityIdForGeohashCached), and only the tag `city` reaches that
 * map.
 *
 * `blocking` expires the tags at once, for a caller whose next read must see
 * the new values; otherwise each cache serves its old value one more time.
 */
export function revalidateAfterCityWrite(
    city: Pick<City, 'id' | 'realm'>,
    { discoveryChanged, blocking }: { discoveryChanged: boolean; blocking: boolean },
): void {
    const tags = [
        ...(discoveryChanged ? ['city'] : []),
        `city:${city.id}`,
        ...cityListTags(city.realm),
        landingSubjectsTag(city.realm),
        upcomingMeetingsTag(city.realm),
    ];
    revalidateAfterResponse(blocking ? { blockingTags: tags } : { tags });
}
