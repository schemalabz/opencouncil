import type { City, Prisma } from '@prisma/client';
import { selectOf } from '@/lib/utils/pickFields';

/**
 * The fields that an edit of a city may write. Not the kind of authority: it
 * is set when the city is created (see updateCityFormDataSchema). Not the
 * boundary: it is written through PostGIS (updateCityGeometryDirect).
 */
export type CityUpdateData = Partial<
  Omit<City, 'id' | 'createdAt' | 'updatedAt' | 'geometry' | 'authorityType'>
>;

/**
 * The settings of a city that an editor of the city may change, in one list.
 * The edit route of the form, the update_city tool and the `admin` block of
 * get_city read it. For a new setting, the compiler names each place that it
 * must reach: the form schema, the fields of the tools and the stored
 * settings of get_city. The logo is an upload, so the route writes it on its
 * own. The kind of authority is set when the city is created and never changes.
 */
export const CITY_SETTINGS_KEYS = [
  'name', 'name_en', 'name_municipality', 'name_municipality_en', 'timezone',
  'supportsNotifications', 'consultationsEnabled', 'highlightCreationPermission', 'diavgeiaUid',
] as const satisfies ReadonlyArray<keyof City>;

export type CitySettingsKey = (typeof CITY_SETTINGS_KEYS)[number];
export type CitySettings = Pick<City, CitySettingsKey>;

/** The settings as a select and as a pick mask of a response schema. */
export const citySettingsSelect = selectOf(CITY_SETTINGS_KEYS) satisfies Prisma.CitySelect;

/**
 * The fields of a city that the admin of its realm sets when they onboard it:
 * they make a city a customer, or change its content language.
 */
export const CITY_REALM_ADMIN_KEYS = ['status', 'language'] as const satisfies ReadonlyArray<keyof City>;

/** The realm names the tenant: only a superadmin moves a city to another one. */
export const CITY_SUPERADMIN_KEYS = ['realm'] as const satisfies ReadonlyArray<keyof City>;

/** A city with the kind of authority that it is: what the search needs to tell a region from a municipality. */
export const cityAuthoritySelect = { id: true, authorityType: true } satisfies Prisma.CitySelect;

export type CityAuthority = Prisma.CityGetPayload<{ select: typeof cityAuthoritySelect }>;
