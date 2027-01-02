import * as z from 'zod';
import { isTimeZone } from '@/lib/formatters/time';
import { AuthorityType, CityStatus, HighlightCreationPermission, CityLanguage, Realm, type City } from '@prisma/client';
import { blankToNull, logoFile, queryFlag, stringBoolean, webUrl } from './primitives';
import { vmsg } from './messages';
import { CITY_REALM_ADMIN_KEYS, CITY_SETTINGS_KEYS, CITY_SUPERADMIN_KEYS } from '@/lib/db/types/city';
import { definedFields } from '@/lib/utils/pickFields';

// Prisma enum schemas
export const authorityTypeSchema = z.enum(AuthorityType);
export const cityStatusSchema = z.enum(CityStatus);
export const highlightCreationPermissionSchema = z.enum(HighlightCreationPermission);
export const cityLanguageSchema = z.enum(CityLanguage);
export const realmSchema = z.enum(Realm);

/** Compact metadata of the stored municipal outline; null means no boundary. */
export const cityBoundarySummarySchema = z.object({
  geometryType: z.enum(['Polygon', 'MultiPolygon']),
  polygonCount: z.number().int().positive(),
});
export type CityBoundarySummary = z.output<typeof cityBoundarySummarySchema>;

// Default values — single source of truth for the entire app.
// These mirror the Prisma schema defaults and are used by:
//   - Frontend forms (React Hook Form defaultValues in CityForm.tsx)
//   - Create route (merged into parsed data before DB insert)
//   - Seed script (prisma/seed.ts)
//
// IMPORTANT: Do NOT bake these into Zod schemas via .default().
// Schemas define validation & transformation only. Defaults are applied
// at the call site (route handler, form component, seed) by spreading
// CITY_DEFAULTS. This keeps the update schema clean — absent fields
// stay undefined, meaning "don't change", rather than silently
// reverting to a default value.
export const CITY_DEFAULTS = {
  status: 'pending' as CityStatus,
  authorityType: 'municipality' as AuthorityType,
  supportsNotifications: false,
  consultationsEnabled: false,
  highlightCreationPermission: 'ADMINS_ONLY' as HighlightCreationPermission,
  language: 'el' as CityLanguage,
  realm: 'greece' as Realm,
} as const;

type NewCityRow = Omit<City, 'createdAt' | 'updatedAt' | 'peopleOrdering'>;

/**
 * The columns that a caller may give a new city: its settings, the fields of
 * a superadmin, and the fields that only a new city has.
 */
const NEW_CITY_KEYS = [
  ...CITY_SETTINGS_KEYS, ...CITY_REALM_ADMIN_KEYS, ...CITY_SUPERADMIN_KEYS, 'id', 'authorityType', 'logoImage', 'wikipediaId', 'population',
] as const satisfies ReadonlyArray<keyof NewCityRow>;

/** The fields that a new city must name. Every other field takes CITY_DEFAULTS, or null. */
export type NewCity = Pick<City, 'id' | 'name' | 'name_en' | 'name_municipality' | 'name_municipality_en' | 'timezone'>
  & Partial<Pick<City, (typeof NEW_CITY_KEYS)[number]>>;

/**
 * The row of a new city, for every writer of one: the form route and the
 * create_city tool. A field that the caller leaves undefined takes its default.
 * A key that is not in NEW_CITY_KEYS stays out: both callers spread a parsed
 * request into it, and prisma.city.create refuses a key that is not a column.
 */
export function newCityData(city: NewCity): NewCityRow {
  return {
    ...CITY_DEFAULTS,
    logoImage: null,
    wikipediaId: null,
    diavgeiaUid: null,
    population: null,
    regionId: null,
    ...definedFields(city, NEW_CITY_KEYS),
  };
}

// The id is part of every URL of the city.
export const cityIdSchema = z.string().min(2, {
  error: vmsg('cityIdMin2'),
}).regex(/^[a-z-]+$/, {
  error: vmsg('cityIdFormat'),
});

// Base field definitions — validation and transformation only, no defaults.
// Shared between frontend (baseCityFormSchema) and backend (baseCityFormDataSchema).
export const baseCityFields = {
  name: z.string().min(2, {
    error: vmsg('cityNameMin2'),
  }),
  name_en: z.string().min(2, {
    error: vmsg('cityNameEnMin2'),
  }),
  name_municipality: z.string().min(2, {
    error: vmsg('municipalityNameMin2'),
  }),
  name_municipality_en: z.string().min(2, {
    error: vmsg('municipalityNameEnMin2'),
  }),
  timezone: z.string().min(1, {
    error: vmsg('timezoneRequired'),
  }).refine(isTimeZone, {
    error: vmsg('timezoneInvalid'),
  }),
  authorityType: authorityTypeSchema,
  status: cityStatusSchema,
  supportsNotifications: z.boolean(),
  consultationsEnabled: z.boolean(),
  highlightCreationPermission: highlightCreationPermissionSchema,
  language: cityLanguageSchema,
  realm: realmSchema,
};

/**
 * The uid of an organization on Diavgeia, e.g. "6314" for ΔΗΜΟΣ ΧΑΛΑΝΔΡΙΟΥ.
 * Every uid of its open data API (/opendata/organizations.json) is digits.
 */
export const diavgeiaUidValue = z.string().trim().regex(/^\d+$/, {
  error: vmsg('diavgeiaUidFormat'),
});

// In a form, an empty field, or one of spaces only, means no uid.
const diavgeiaUidOrBlank = z.string().trim().regex(/^\d*$/, {
  error: vmsg('diavgeiaUidFormat'),
});

// Base schema for frontend forms (React Hook Form) — uses booleans directly
export const baseCityFormSchema = z.object({
  ...baseCityFields,
  diavgeiaUid: diavgeiaUidOrBlank.optional(),
  // The id of the region of a municipality. An empty value means no region.
  regionId: z.string().optional(),
});

// Base schema for FormData (backend API routes) — transforms strings to booleans
export const baseCityFormDataSchema = z.object({
  ...baseCityFields,
  authorityType: authorityTypeSchema,
  supportsNotifications: stringBoolean,
  consultationsEnabled: stringBoolean,
  diavgeiaUid: blankToNull(diavgeiaUidOrBlank),
  // The region of a municipality. The writer checks the target
  // (assertRegionLinkAllowed), so the schema checks the shape only.
  regionId: blankToNull(z.string().trim()),
  // Pasted boundary GeoJSON, still as text: routes parse it with
  // parseBoundaryInput (shared with the form) and write via PostGIS.
  // Absent/empty = leave the stored geometry unchanged.
  geometry: blankToNull(z.string()),
});

// Create schema for FormData (POST route)
export const createCityFormDataSchema = baseCityFormDataSchema.extend({
  id: cityIdSchema,
  logoImage: logoFile({ error: 'Logo image is required' }).meta({ description: 'Logo image file' }),
});

// Update schema for FormData (PUT route) — all fields optional.
// Since there are no .default() values in the base schema, .partial()
// is sufficient: absent fields are undefined = "don't change".
// The kind of the authority is set when the city is created (#993), so an
// update has no kind. A city created with the wrong kind, or a move of
// cities to a new kind, is a maintenance change outside the app, which
// also checks the bodies of each city against the new kind.
export const updateCityFormDataSchema = baseCityFormDataSchema.omit({ authorityType: true }).partial().extend({
  logoImage: logoFile().optional().nullable().meta({ description: 'Replacement logo image file' }),
});

// The link of the call to action of a city message: an http(s) URL, which the
// message opens in a new tab, or a path on this site, which it navigates to.
// The path starts with one slash. A second slash or a backslash would make
// the browser read the rest as a host.
const cityMessageLinkError = vmsg('cityMessageLink');
export const cityMessageLinkSchema = z.union([
  webUrl(),
  z.string().regex(/^\/(?![/\\])/),
], { error: cityMessageLinkError });

// The PUT route's fields that are not city columns: the logo removal flag
// and the city message. The route writes the message for a superadmin only,
// and a request without hasMessage leaves the message as it is.
export const updateCityRequestFormDataSchema = updateCityFormDataSchema.extend({
  removeLogoImage: stringBoolean.default(false),
  hasMessage: stringBoolean.optional(),
  messageEmoji: z.string().optional(),
  messageTitle: z.string().optional(),
  messageDescription: z.string().optional(),
  messageCallToActionText: z.string().optional(),
  messageCallToActionUrl: z.union([cityMessageLinkSchema, z.literal('')], { error: cityMessageLinkError }).optional(),
  messageCallToActionExternal: stringBoolean.default(false),
  messageIsActive: stringBoolean.default(false),
});

// Frontend form schema (extends base with id and logoImage)
export const cityFormSchema = baseCityFormSchema.extend({
  id: cityIdSchema,
  logoImage: z.file().optional(),
});

// Query of GET /cities. includeUnlisted reads as a query flag: an empty value
// is false, like every other query flag of the API.
export const citiesListQuerySchema = z.object({
  includeUnlisted: queryFlag.default(false).meta({
    description: 'When "true", includes non-public (pending) cities the user can administer',
    example: 'false',
  }),
});
