import type { Realm } from "@prisma/client";
import { getCities } from "@/lib/db/cities";
import { getAdminRealms } from "@/lib/auth";
import { CitiesAdminTable } from "@/components/admin/cities/cities-table";
import { ALL_REALMS } from "@/lib/realm";
import { realmBaseUrl } from "@/lib/utils/realmBaseUrl";

export default async function CitiesAdminPage() {
    // Superadmins see every city; realm admins the cities of their realms.
    // Includes unlisted + pending so the admin view is complete.
    const realms = await getAdminRealms();
    const cities = await getCities({ includeNonPublic: true }, realms);
    const realmBaseUrls = Object.fromEntries(ALL_REALMS.map((realm) => [realm, realmBaseUrl(realm)])) as Record<Realm, string>;
    return <CitiesAdminTable cities={cities} realmBaseUrls={realmBaseUrls} realms={realms ?? [...ALL_REALMS]} />;
}
