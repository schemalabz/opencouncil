import * as z from 'zod';
import { CitySchema, AdministrativeBodySchema, AdministrativeBodyWithSettingsSchema, PartySchema } from '@/lib/openapi/entities';
import type { CitySettingsKey } from '@/lib/db/types/city';
import { administrativeBodyEditSelect } from '@/lib/db/types/administrativeBody';
import { cityBoundarySummarySchema, cityIdSchema, highlightCreationPermissionSchema } from '@/lib/zod-schemas/city';
import { webUrl } from '@/lib/zod-schemas/primitives';

export const getCityToolInput = z.strictObject({ cityId: cityIdSchema });

/**
 * The settings as stored, without the rules of the form: a stored value that
 * an older form accepted must not turn a read, or a write that succeeded,
 * into an error.
 */
const storedCitySettingsSchema = z.object({
    name: z.string(),
    name_en: z.string(),
    name_municipality: z.string(),
    name_municipality_en: z.string(),
    timezone: z.string(),
    supportsNotifications: z.boolean(),
    consultationsEnabled: z.boolean(),
    highlightCreationPermission: highlightCreationPermissionSchema,
    diavgeiaUid: z.string().nullable(),
    regionId: z.string().nullable(),
} satisfies Record<CitySettingsKey, z.ZodType>);

// Compose the existing REST entity fields, without inheriting its OpenAPI
// component id or exposing its full database row and administrative settings.
export const cityProfileSchema = z.object({
    ...CitySchema.pick({
        id: true, name: true, name_en: true, name_municipality: true, name_municipality_en: true,
        authorityType: true, realm: true, status: true, language: true, timezone: true,
    }).shape,
    // Existing MCP alias retained for clients; official names above match REST.
    municipality: CitySchema.shape.name_municipality,
    officialSupport: z.boolean(),
    boundary: cityBoundarySummarySchema.nullable(),
    counts: z.object({ meetings: z.number().int().nonnegative(), people: z.number().int().nonnegative(), parties: z.number().int().nonnegative() }),
    administrativeBodies: z.array(AdministrativeBodySchema.pick({ id: true, name: true, name_en: true, type: true, tier: true })),
    parties: z.array(PartySchema.pick({ id: true, name: true, name_en: true }).extend({ url: webUrl() })),
    url: webUrl(),
    admin: z.object({
        settings: storedCitySettingsSchema,
        administrativeBodies: z.array(AdministrativeBodyWithSettingsSchema.pick({ id: true, decisionConventions: true, ...administrativeBodyEditSelect })),
    }).optional().meta({ description: 'Only for a superadmin or an admin of the city, not for the admin of one body: the stored settings of the city and of each body. '
        + 'update_city and update_administrative_body change them, except showUnreviewedTranscript, which changes on the admin page of the city only.' }),
});
export type CityProfile = z.output<typeof cityProfileSchema>;

/** For each field of a shape, its value before and after a write, when the write changed it. */
function changesOf<S extends z.ZodRawShape>(shape: S) {
    return Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, z.object({ before: value, after: value }).optional()])) as {
        [K in keyof S]: z.ZodOptional<z.ZodObject<{ before: S[K]; after: S[K] }>>;
    };
}

export const cityChangesSchema = z.strictObject({
    status: z.object({ before: CitySchema.shape.status, after: z.literal('demo') }).optional(),
    boundary: z.object({ before: cityBoundarySummarySchema.nullable(), after: cityBoundarySummarySchema }).optional(),
    ...changesOf(storedCitySettingsSchema.shape),
});
export type CityChanges = z.output<typeof cityChangesSchema>;

export const updateCityResultSchema = z.object({
    city: cityProfileSchema,
    changed: z.boolean(),
    changes: cityChangesSchema,
}).superRefine((result, ctx) => {
    if (result.changed !== (Object.keys(result.changes).length > 0)) {
        ctx.addIssue({ code: 'custom', message: 'changed must agree with changes' });
    }
});
export type UpdateCityResult = z.output<typeof updateCityResultSchema>;
