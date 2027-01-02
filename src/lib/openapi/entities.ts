import * as z from 'zod';
import { DocumentKind, PeopleOrdering } from '@prisma/client';
import { baseCityFields } from '@/lib/zod-schemas/city';
import { administrativeBodyTypeSchema, bodyTierSchema, notificationBehaviorSchema } from '@/lib/zod-schemas/administrativeBody';
import { decisionConventionsRecordSchema } from '@/lib/decisionConventions';

// The response schemas of the records that several route files return. The
// handlers send Prisma payloads, so each schema lists the columns of its
// model; the response test parses real handler output with them.

const cityCountsSchema = z.object({
    persons: z.number().int(),
    parties: z.number().int(),
    councilMeetings: z.number().int(),
});

// Reuse baseCityFields (single source of truth for model field names and
// types), then add the DB-generated fields that aren't part of the form.
export const CitySchema = z.object({
    id: z.string(),
    ...baseCityFields,
    peopleOrdering: z.enum(PeopleOrdering),
    logoImage: z.string().nullable(),
    diavgeiaUid: z.string().nullable(),
    regionId: z.string().nullable(),
    wikipediaId: z.string().nullable(),
    population: z.number().int().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
}).meta({ id: 'City' });

export const CityWithCountsSchema = CitySchema.extend({
    _count: cityCountsSchema,
}).meta({ id: 'CityWithCounts' });

// Matches CityMinimalWithCounts returned by getAllCitiesMinimal(), plus the
// `officialSupport` flag that GET /api/cities/all derives from the status.
export const CityMinimalSchema = CitySchema.pick({
    id: true,
    name: true,
    name_en: true,
    name_municipality: true,
    name_municipality_en: true,
    logoImage: true,
    timezone: true,
    supportsNotifications: true,
    status: true,
    authorityType: true,
}).extend({
    officialSupport: z.boolean(),
    _count: cityCountsSchema,
}).meta({ id: 'CityMinimal' });

// GET /api/cities/{cityId} returns CityWithCounts + PostGIS geometry (getCity includes _count).
export const CityWithGeometrySchema = CityWithCountsSchema.extend({
    geometry: z.record(z.string(), z.unknown()).nullable().optional().meta({ description: 'GeoJSON geometry' }),
}).meta({ id: 'CityWithGeometry' });

// The public fields of an administrative body (publicAdministrativeBodySelect),
// as every public read that includes the relation returns them.
export const AdministrativeBodySchema = z.object({
    id: z.string(),
    name: z.string(),
    name_en: z.string(),
    type: administrativeBodyTypeSchema,
    tier: bodyTierSchema.meta({ description: 'primary: its content shows by default. secondary: only when a reader passes `tier` or the id of the body. A body type narrows inside the tier.' }),
    cityId: z.string(),
    youtubeChannelUrl: z.string().nullable(),
    place: z.string().nullable().meta({ description: 'The hall where the body meets as a rule.' }),
}).meta({ id: 'AdministrativeBody' });

// The whole AdministrativeBody row with the settings of the municipality. Only
// the admin writes return it: to an admin of the city, and the contacts and
// conventions writes also to an admin of the body and to a records keeper.
export const AdministrativeBodyWithSettingsSchema = AdministrativeBodySchema.extend({
    notificationBehavior: notificationBehaviorSchema,
    showUnreviewedTranscript: z.boolean(),
    diavgeiaUnitIds: z.array(z.string()).meta({
        description: 'Diavgeia scopes polled for the decisions of the body, each `unit[:signer]`.',
    }),
    decisionConventions: decisionConventionsRecordSchema.nullable().meta({
        description: 'What the decision documents of the body state, and how. Null until set. '
            + 'A record stored before 2026-09-14 with older names in attendanceChangeAnchors is answered with the current names.',
    }),
    secretaryName: z.string().nullable().meta({
        description: 'The secretary who signs the minutes of a body with no member in the role «Γραμματέας». '
            + 'Null: no stored name. Only an admin of the city sets it. No public answer and no MCP tool returns it. '
            + 'The contacts and the conventions writes return it to an admin of the body and to a records keeper.',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
}).meta({ id: 'AdministrativeBodyWithSettings' });

// One document of the "Αποστολή Εγγράφων" section of a body (#874).
export const DocumentSendSettingSchema = z.object({
    kind: z.enum(DocumentKind),
    enabled: z.boolean(),
    enabledAt: z.iso.datetime().meta({
        description: 'When the document was last switched on. Only a meeting held at or after it goes out on its own.',
    }),
    recipientEmails: z.array(z.string()).meta({ description: 'The first address is To, the rest are CC.' }),
    templateId: z.string().nullable().meta({
        description: 'The document template of this send. Null: the document of the kind as the platform defines it. Only a superadmin sets it.',
    }),
    maxWaitDays: z.number().int().nullable().meta({
        description: 'The minutes go out no later than this many calendar days after the meeting, complete or not. Null: 5 days. Only a superadmin sets it.',
    }),
}).meta({ id: 'DocumentSendSetting' });

// A body as the body form of an admin of the city reads it: the settings and
// the document send settings.
export const AdministrativeBodyWithSendSettingsSchema = AdministrativeBodyWithSettingsSchema.extend({
    documentSendSettings: z.array(DocumentSendSettingSchema),
}).meta({ id: 'AdministrativeBodyWithSendSettings' });

// Matches the Party Prisma model fields returned by the handlers.
export const PartySchema = z.object({
    id: z.string(),
    name: z.string(),
    name_en: z.string(),
    name_short: z.string(),
    name_short_en: z.string(),
    colorHex: z.string(),
    logo: z.string().nullable(),
    cityId: z.string(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
}).meta({ id: 'Party' });

// Matches the Person Prisma model fields returned by the handlers.
export const PersonSchema = z.object({
    id: z.string(),
    name: z.string(),
    name_en: z.string(),
    name_short: z.string(),
    name_short_en: z.string(),
    image: z.string().nullable(),
    profileUrl: z.string().nullable(),
    cityId: z.string(),
    activeFrom: z.iso.datetime().nullable(),
    activeTo: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
}).meta({ id: 'Person' });

// Matches RoleWithRelations: the Role columns and the party, body and city
// that the role is in.
export const RoleSchema = z.object({
    id: z.string(),
    personId: z.string(),
    cityId: z.string().nullable(),
    partyId: z.string().nullable(),
    administrativeBodyId: z.string().nullable(),
    isHead: z.boolean(),
    name: z.string().nullable(),
    name_en: z.string().nullable(),
    electedOrder: z.number().int().nullable(),
    startDate: z.iso.datetime().nullable(),
    endDate: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    party: PartySchema.nullable(),
    administrativeBody: AdministrativeBodySchema.nullable(),
    city: CitySchema.nullable(),
}).meta({ id: 'Role' });

// Matches PersonWithRelations — a Person plus their roles.
export const PersonWithRolesSchema = PersonSchema.extend({
    roles: z.array(RoleSchema),
}).meta({ id: 'PersonWithRoles' });

// Matches PartyWithPersons returned by getPartiesForCity() and getParty():
// each person is a PersonWithRoles (deduplicated from the party's roles).
export const PartyWithPeopleSchema = PartySchema.extend({
    people: z.array(PersonWithRolesSchema),
}).meta({ id: 'PartyWithPeople' });
