import * as z from 'zod';
import { AdministrativeBodyType, BodyTier, DocumentKind, NotificationBehavior } from '@prisma/client';
import { decisionConventionsRecordSchema, decisionConventionsSchema } from '@/lib/decisionConventions';
import { TIER_SCOPES } from '@/lib/utils/bodyTier';
import { parseChannelRef } from '@/lib/utils/youtube';
import { DOCUMENT_KINDS, MAX_WAIT_DAYS_LIMIT, splitRecipients } from '@/lib/documents/settings';
import type { DocumentSendSettingRow } from '@/lib/db/types/documentSend';
import { blankToNull, webUrl } from './primitives';
import { vmsg } from './messages';

export const administrativeBodyTypeSchema = z.enum(AdministrativeBodyType);
export const notificationBehaviorSchema = z.enum(NotificationBehavior);
export const bodyTierSchema = z.enum(BodyTier);

/** The most bodies that one request changes. The bodies of every city together are fewer. */
const MAX_BODIES_PER_SETTING_CHANGE = 2000;

// JSON body of PATCH /api/admin/notifications/configuration
export const setNotificationBehaviorRequestSchema = z.object({
    bodyIds: z.array(z.string().min(1)).min(1).max(MAX_BODIES_PER_SETTING_CHANGE),
    notificationBehavior: notificationBehaviorSchema,
});

/** The rule of the `tier` input of every reader list, for the API and MCP descriptions. */
export const TIER_SCOPE_RULE = 'primary (the default), secondary or all. A secondary body (`tier: secondary` on the body; every youth council by default) shows only when you pass `tier` or its id. A body type narrows inside the tier and never widens it.';

/** The `tier` input of a reader list (see BodyScope). */
export const tierScopeSchema = z.enum(TIER_SCOPES);

// Field rules of an administrative body — validation only, no defaults.
// Shared by the body form, the body routes, and the city import
// (zod-schemas/cityPopulation.ts).
export const baseAdministrativeBodyFields = {
    name: z.string().min(2, {
        error: vmsg('bodyNameMin2'),
    }),
    name_en: z.string().min(2, {
        error: vmsg('bodyNameEnMin2'),
    }),
    type: administrativeBodyTypeSchema,
};

// pollLivestreams can only use a URL that parseChannelRef resolves, so reject
// any other URL here (a /c/ vanity URL, a playlist, a search results page).
// webUrl first: parseChannelRef reads a value without a slash as a bare handle.
export const youtubeChannelUrlValue = webUrl({
    error: vmsg('invalidUrl'),
}).refine(val => parseChannelRef(val) !== null, {
    error: vmsg('youtubeChannelUrl'),
});
// The "unit" / "unit:signer" form that parseDiavgeiaUnitScope reads, narrowed to digits:
// Diavgeia unit and signer uids are numbers, so a comma-joined paste ("1,2") or a stray
// colon ("1:") is refused instead of saved as one entry.
export const diavgeiaUnitIdValue = z.string().trim().regex(/^\d+(:\d+)?$/, { error: 'Expected a Diavgeia unit uid, or unit:signer' });

// The hall where the body meets as a rule.
export const bodyPlaceValue = z.string().trim().max(200);

// The secretary who signs the minutes of a body with no member in the role «Γραμματέας» (#1050).
const bodySecretaryNameValue = z.string().trim().max(120);

// In a request, an absent channel stays as it is. An empty string or null clears it.
const youtubeChannelUrlRequest = blankToNull(z.union([youtubeChannelUrlValue, z.literal('')]));

/** The longest wait of the minutes of a body, as the form and the routes take it. */
export const maxWaitDaysValue = z.number().int().min(1).max(MAX_WAIT_DAYS_LIMIT);

// One document of the "Αποστολή Εγγράφων" section, as the routes receive it.
// An enabled document needs somebody to send it to.
// `templateId` and `maxWaitDays` are for a superadmin only (#1036): the writers
// in src/lib/db/administrativeBodies.ts refuse them from any other person.
// Absent: the stored value stays. Null: the document of the kind, and
// MINUTES_THRESHOLD_DAYS.
export const documentSendSettingInputSchema = z.object({
    kind: z.enum(DocumentKind),
    enabled: z.boolean(),
    recipientEmails: z.array(z.email()),
    templateId: z.string().min(1).max(64).nullable().optional(),
    maxWaitDays: maxWaitDaysValue.nullable().optional(),
}).refine(setting => !setting.enabled || setting.recipientEmails.length > 0, {
    error: 'An enabled document needs at least one recipient',
    path: ['recipientEmails'],
});

export type DocumentSendSettingInput = z.infer<typeof documentSendSettingInputSchema>;

// JSON body of POST /administrative-bodies and PUT /administrative-bodies/{bodyId}.
// On PUT, an absent field stays as it is.
export const administrativeBodySchema = z.object({
    ...baseAdministrativeBodyFields,
    youtubeChannelUrl: youtubeChannelUrlRequest,
    // Absent: the settings of the body stay as they are
    documentSendSettings: z.array(documentSendSettingInputSchema).optional(),
    // Absent on POST: the default of the type (defaultTierOf). Absent on PUT: as it is.
    tier: bodyTierSchema.optional(),
    notificationBehavior: notificationBehaviorSchema.optional(),
    showUnreviewedTranscript: z.boolean().optional(),
    // An empty string clears it.
    place: blankToNull(bodyPlaceValue),
    // An empty string clears it. Only this schema takes it: an admin of the body does not set it.
    secretaryName: blankToNull(bodySecretaryNameValue),
    // Comma-separated in the request, an array in the database. An empty string clears it.
    diavgeiaUnitIds: z.string().optional().transform(val => val?.split(',').map(s => s.trim()).filter(Boolean)),
});

// JSON body of PUT /administrative-bodies/{bodyId} from an admin of the body,
// who may change the YouTube channel, the document send settings and, on a
// secondary body, the updates switch, and no other field (#828, #874, #829).
// The updates switch is on or off: a secondary body has nobody to approve a
// pending notification, so NOTIFICATIONS_APPROVAL is not offered.
export const administrativeBodyContactsSchema = z.object({
    youtubeChannelUrl: youtubeChannelUrlRequest,
    documentSendSettings: z.array(documentSendSettingInputSchema).optional(),
    notificationBehavior: z.enum(['NOTIFICATIONS_DISABLED', 'NOTIFICATIONS_AUTO']).optional(),
});

// JSON body of PUT /administrative-bodies/{bodyId} that confirms the decision
// conventions of the body. It carries only the conventions.
export const confirmConventionsRequestSchema = z.object({
    confirmConventions: z.literal(true),
    decisionConventions: decisionConventionsSchema,
});

// JSON body of PUT /administrative-bodies/{bodyId} from an admin of the city:
// an update of the body, or a confirmation of its conventions. confirmConventions selects the variant,
// so the issues of a failed confirmation have paths under decisionConventions.
export const updateAdministrativeBodyRequestSchema = z.discriminatedUnion('confirmConventions', [
    confirmConventionsRequestSchema,
    administrativeBodySchema.extend({ confirmConventions: z.literal(false).optional() }),
]);

const emailSchema = z.email();

/** A comma-separated CC list, as the form holds it, split into addresses. */
export function splitEmailList(value: string): string[] {
    return value.split(',').map(email => email.trim()).filter(email => email !== '');
}

// One card of the "Αποστολή Εγγράφων" section: the switch, the To address and
// the comma-separated CC list. The addresses are checked whenever they are
// typed; a To address is required only for a document that is switched on.
// The template and the days show for a superadmin only (#1036). Null is the
// document of the kind, and MINUTES_THRESHOLD_DAYS.
export const documentSendCardSchema = z.object({
    enabled: z.boolean(),
    to: z.string().trim(),
    cc: z.string(),
    templateId: z.string().nullable(),
    maxWaitDays: maxWaitDaysValue.nullable(),
}).superRefine((card, ctx) => {
    if (card.enabled && card.to === '') {
        ctx.addIssue({ code: 'custom', path: ['to'], message: vmsg('documentRecipientRequired') });
    } else if (card.to !== '' && !emailSchema.safeParse(card.to).success) {
        ctx.addIssue({ code: 'custom', path: ['to'], message: vmsg('invalidEmail') });
    }
    if (!splitEmailList(card.cc).every(email => emailSchema.safeParse(email).success)) {
        ctx.addIssue({ code: 'custom', path: ['cc'], message: vmsg('invalidEmailList') });
    }
});

export type DocumentSendCard = z.infer<typeof documentSendCardSchema>;

export const documentSendCardsSchema = z.object(
    Object.fromEntries(DOCUMENT_KINDS.map(document => [document, documentSendCardSchema])) as Record<DocumentKind, typeof documentSendCardSchema>,
);

export type DocumentSendCards = z.infer<typeof documentSendCardsSchema>;

/** The cards of the form from the stored settings; a document with no row is off and empty. */
export function documentSendCardsFromSettings(settings: DocumentSendSettingRow[] | undefined): DocumentSendCards {
    const cards = {} as DocumentSendCards;
    for (const kind of DOCUMENT_KINDS) {
        const setting = settings?.find(s => s.kind === kind);
        const { to, cc } = splitRecipients(setting?.recipientEmails ?? []);
        cards[kind] = {
            enabled: setting?.enabled ?? false,
            to: to ?? '',
            cc: cc.join(', '),
            templateId: setting?.templateId ?? null,
            maxWaitDays: setting?.maxWaitDays ?? null,
        };
    }
    return cards;
}

/**
 * The request body of the routes from the cards of the form. Only the form of
 * a superadmin sends the template and the days: the routes refuse them from
 * any other person, and a request without them leaves the stored values.
 */
export function documentSendSettingsFromCards(cards: DocumentSendCards, { superadmin = false }: { superadmin?: boolean } = {}): DocumentSendSettingInput[] {
    return DOCUMENT_KINDS.map(kind => {
        const card = cards[kind];
        return {
            kind,
            enabled: card.enabled,
            recipientEmails: [...(card.to.trim() ? [card.to.trim()] : []), ...splitEmailList(card.cc)],
            ...(superadmin ? { templateId: card.templateId, maxWaitDays: card.maxWaitDays } : {}),
        };
    });
}

// Frontend form schema (React Hook Form).
export const administrativeBodyFormSchema = z.object({
    ...baseAdministrativeBodyFields,
    // Sent as it is: the request reads an empty field as a clear.
    youtubeChannelUrl: z.union([youtubeChannelUrlValue, z.literal('')]).optional(),
    documentSendSettings: documentSendCardsSchema,
    tier: bodyTierSchema,
    notificationBehavior: notificationBehaviorSchema,
    place: z.string().max(200).optional(),
    secretaryName: z.string().max(120).optional(),
    showUnreviewedTranscript: z.boolean(),
    diavgeiaUnitIds: z.string().optional(),
    // Edited through its own fields and written by its own Confirm button, not
    // by this form's submit. Held as the parsed record, so the fields and the
    // Confirm handler take a typed value rather than an unchecked one.
    decisionConventions: decisionConventionsRecordSchema.nullable(),
});

export type AdministrativeBodyFormOutput = z.output<typeof administrativeBodyFormSchema>;
export type AdministrativeBodyFormInput = z.input<typeof administrativeBodyFormSchema>;

// Frontend form of the page of the body: the fields that an admin of the body changes (#828, #874).
// The updates switch of a secondary body (#829) is a boolean here: the page sends
// NOTIFICATIONS_AUTO or NOTIFICATIONS_DISABLED, and only when the switch moved.
export const bodyContactsFormSchema = administrativeBodyFormSchema
    .pick({ youtubeChannelUrl: true, documentSendSettings: true })
    .extend({ updatesOn: z.boolean() });
