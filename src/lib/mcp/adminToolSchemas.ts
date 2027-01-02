import * as z from 'zod';
import { AuthorityType, MeetingKind, Realm } from '@prisma/client';
import { meetingKindTitle } from '@opencouncil/ui/lib/meeting-title';
import type { MEETING_RECORD_INPUT_KEYS } from '@/lib/meetingLifecycleRules';
import { MAX_LOOKUP_ADAS, STARTABLE_MEETING_TASKS } from '@/lib/tasks/startableTasks';
import { baseCityFields, cityIdSchema, diavgeiaUidValue } from '@/lib/zod-schemas/city';
import type { CitySettingsKey } from '@/lib/db/types/city';
import { baseMeetingFields } from '@/lib/zod-schemas/meeting';
import { isoZonedDateTime } from '@/lib/zod-schemas/dates';
import { diavgeiaAda, refuseDuplicateKeys, webUrl } from '@/lib/zod-schemas/primitives';
import { UPLOAD_FORMAT_NAMES, type UploadKind } from '@/types/upload';
import { completeUploadRequestSchema, uploadSizeBytes } from '@/lib/zod-schemas/upload';
import { createTopicSchema, topicLabelKeys } from '@/lib/zod-schemas/topic';
import {
    baseAdministrativeBodyFields,
    bodyPlaceValue,
    bodyTierSchema,
    diavgeiaUnitIdValue,
    notificationBehaviorSchema,
    youtubeChannelUrlValue,
} from '@/lib/zod-schemas/administrativeBody';
import { decisionUpsertSchema } from '@/lib/zod-schemas/decision';
import { CONVENTION_FIELDS, CONVENTION_FLAGS, decisionConventionsRecordSchema } from '@/lib/decisionConventions';
import { catalogText } from '@/i18n/catalogText';
import enAdmin from '../../../messages/en/admin.json';
import { ADAM_FORMAT_MESSAGE, ADAM_REGEX, offerFormSchema } from '@/lib/zod-schemas/offer';

/**
 * The input schemas of the admin tools. adminTools.ts registers them, and
 * adminData.ts takes their output types as its arguments, so a field exists in
 * one place only. They are in their own module so that they load without the
 * write layer: adminData.ts and adminTools.ts pull in server-only, Prisma and
 * env.mjs, and a test of the field rules needs none of them.
 *
 * The meeting tools build on baseMeetingFields, so a meeting that the REST
 * API takes, the tools take too, with the same link and body rules. The date
 * is stricter: REST also takes a date-only value, which the write reads as
 * UTC midnight. An agent must give the start time of the meeting.
 */

const meetingDateTime = isoZonedDateTime({
    error: 'dateTime needs a date, a time and a UTC offset, e.g. 2026-11-05T18:00+02:00',
}).meta({ description: 'Date and start time of the meeting with a UTC offset, e.g. "2026-11-05T18:00+02:00". '
    + 'Seconds are optional. A date without a time, or a time without an offset, is refused' });

/**
 * The record of a meeting, as the municipality announces it. Both meeting
 * tools take the same fields; the write path checks the rules of the record.
 * The link to a postponed meeting is not here: create_meeting adds it, and
 * update_meeting never changes it, because a new link changes which meetings
 * the public sees.
 */
// The words that an invitation prints for each kind, as the meeting titles use them.
const KIND_WORDS = Object.values(MeetingKind).map(kind => `${kind} (${meetingKindTitle(kind, null, 'el')})`).join(', ');

const meetingRecordInput = {
    kind: baseMeetingFields.kind.nullable().optional()
        .meta({ description: `The kind that the invitation prints: ${KIND_WORDS}. `
            + 'Null (the default on create): the record states no single kind, e.g. the invitation is not read yet. '
            + 'An urgent meeting is not a kind: set urgent. '
            + 'The kind, urgent and sessionNumber are facts of a Greek city only: leave them out for a city of another realm' }),
    urgent: baseMeetingFields.urgent.optional()
        .meta({ description: 'The invitation convenes the meeting urgently («Έκτακτη» or «Κατεπείγουσα»). Any kind can be urgent, '
            + 'on every body. Default on create: false' }),
    sessionNumber: baseMeetingFields.sessionNumber.nullable().optional()
        .meta({ description: 'The session number that the invitation prints, e.g. 3 for «3η Τακτική». Never compute it' }),
    scheduleStatus: baseMeetingFields.scheduleStatus.optional(),
    scheduleStatusReason: baseMeetingFields.scheduleStatusReason.nullable().optional(),
    format: baseMeetingFields.format.nullable().optional()
        .meta({ description: 'Null (the default on create): not stated yet, the meeting is expected as usual. '
            + 'byCirculation: a written vote with no recording, so the meeting is never transcribed or polled for a livestream' }),
    closedToPublic: baseMeetingFields.closedToPublic.optional()
        .meta({ description: 'The council decided to meet behind closed doors. Readers see this fact. The meeting is still recorded and transcribed' }),
    noRecording: baseMeetingFields.noRecording.optional()
        .meta({ description: 'The body states that the meeting was not recorded: no video and no transcription, the agenda stays' }),
    place: baseMeetingFields.place.nullable().optional(),
} satisfies Record<(typeof MEETING_RECORD_INPUT_KEYS)[number], z.ZodType>;

// JSON Schema puts a description given before .nullable() inside the string branch, where a client does not show it.
const clearable = <T extends z.ZodType>(field: T) => field.nullable().meta({ description: field.description });

/** The settings of a city, with the rules of the city form, as create_city and update_city take them. */
const citySettingFields = {
    name: baseCityFields.name.meta({ description: 'City name in its own language, e.g. "Χανιά". For a region, the name of the region, e.g. "Κρήτη"' }),
    name_en: baseCityFields.name_en.meta({ description: 'City name in English, e.g. "Chania". For a region, e.g. "Crete"' }),
    name_municipality: baseCityFields.name_municipality
        .meta({ description: 'Official name, e.g. "Δήμος Χανίων". For a region, e.g. "Περιφέρεια Κρήτης"' }),
    name_municipality_en: baseCityFields.name_municipality_en
        .meta({ description: 'Official name in English, e.g. "Municipality of Chania". For a region, e.g. "Region of Crete"' }),
    timezone: baseCityFields.timezone.meta({ description: 'IANA time zone, e.g. "Europe/Athens"' }),
    supportsNotifications: baseCityFields.supportsNotifications
        .meta({ description: 'Whether readers can sign up for the notifications of the city' }),
    consultationsEnabled: baseCityFields.consultationsEnabled
        .meta({ description: 'Whether the city shows its public consultations' }),
    highlightCreationPermission: baseCityFields.highlightCreationPermission
        .meta({ description: 'Who may create highlights of its meetings: ADMINS_ONLY, or EVERYONE who is signed in' }),
    diavgeiaUid: diavgeiaUidValue.meta({ description: 'Greece: the uid of the municipality or the region on Diavgeia, digits only, '
        + 'e.g. "6314" for ΔΗΜΟΣ ΧΑΛΑΝΔΡΙΟΥ. Decision polling needs it. Take the organization of category MUNICIPALITY '
        + 'or REGION, not an old entry of category LOCAL_AUTHORITY with the same name' }),
} satisfies Record<CitySettingsKey, z.ZodType>;

export const updateCityToolInput = z.object({
    cityId: cityIdSchema,
    status: z.literal('demo').optional().meta({ description: 'Publish a pending city as a public demo, or leave a demo unchanged. Supported cities are refused. Send separately from geojson.' }),
    geojson: z.string().min(1).optional().meta({ description: 'The complete verified municipal boundary GeoJSON text, not a URL. '
        + 'Use WGS84 [longitude, latitude] coordinates. Accepts Polygon, MultiPolygon, Feature or FeatureCollection; '
        + 'polygonal features are combined and non-polygonal features ignored. Replaces the existing boundary. Send separately from status.' }),
    ...z.object(citySettingFields).partial().shape,
    diavgeiaUid: clearable(citySettingFields.diavgeiaUid).optional(),
} satisfies Record<'cityId' | 'status' | 'geojson' | CitySettingsKey, z.ZodType>).strict().superRefine(({ cityId, ...changes }, ctx) => {
    if (Object.values(changes).every(value => value === undefined)) {
        ctx.addIssue({ code: 'custom', message: 'Supply geojson, status: "demo" or a setting to change.' });
    }
    if (changes.status !== undefined && changes.geojson !== undefined) {
        ctx.addIssue({ code: 'custom', message: 'Send boundary and publication changes in separate calls.' });
    }
});
export type UpdateCityToolArgs = z.output<typeof updateCityToolInput>;

export const createMeetingToolInput = z.object({
    cityId: z.string().min(1),
    dateTime: meetingDateTime,
    youtubeUrl: baseMeetingFields.youtubeUrl.optional().meta({ description: 'URL of the meeting video' }),
    agendaUrl: baseMeetingFields.agendaUrl.optional().meta({ description: 'URL of the agenda PDF' }),
    municipalMinutesUrl: baseMeetingFields.municipalMinutesUrl.optional()
        .meta({ description: "URL of the municipality's own verbatim minutes (πρακτικά), a PDF or a DOCX. "
            + 'To upload a file, create the meeting first, then upload it with create_upload_url and its meetingId, '
            + 'and set it with update_meeting. A meeting that has them is corrected from them '
            + 'after fixTranscript, with no human review' }),
    administrativeBodyId: baseMeetingFields.administrativeBodyId.optional()
        .meta({ description: 'The body that meets (council, committee, community, youthCouncil). See get_city. Mandatory for a city with authorityType region' }),
    processAgenda: z.boolean().default(false)
        .meta({ description: 'Also queue the task that extracts the subjects from the agenda PDF. Needs agendaUrl' }),
    ...meetingRecordInput,
    postponedFromId: baseMeetingFields.postponedFromId.optional()
        .meta({ description: 'The id of the postponed meeting that this new meeting replaces. When this meeting '
            + 'is released, the postponed meeting is no longer public' }),
});
export type CreateMeetingToolArgs = z.output<typeof createMeetingToolInput>;

export const updateMeetingToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    dateTime: meetingDateTime.optional(),
    youtubeUrl: baseMeetingFields.youtubeUrl.nullable().optional(),
    agendaUrl: baseMeetingFields.agendaUrl.nullable().optional(),
    municipalMinutesUrl: baseMeetingFields.municipalMinutesUrl.nullable().optional()
        .meta({ description: "The municipality's own verbatim minutes. Set it before transcribe to backfill the meeting from them" }),
    administrativeBodyId: baseMeetingFields.administrativeBodyId.nullable().optional(),
    ...meetingRecordInput,
    released: z.boolean().optional().meta({ description: 'Release or unrelease the meeting. Send this separately from detail edits; uses the normal release lifecycle and notification rules' }),
    dryRun: z.boolean().optional().meta({ description: 'Visibility changes only: preview without changing data or scheduling notifications' }),
}).strict().superRefine(({ cityId, meetingId, released, dryRun, ...details }, ctx) => {
    if (released !== undefined && Object.values(details).some(value => value !== undefined)) {
        ctx.addIssue({ code: 'custom', path: ['released'], message: 'Send a visibility change separately from meeting detail edits.' });
    }
    if (dryRun !== undefined && released === undefined) {
        ctx.addIssue({ code: 'custom', path: ['dryRun'], message: 'dryRun applies to a released change only.' });
    }
});
export type UpdateMeetingToolArgs = z.output<typeof updateMeetingToolInput>;

/**
 * The kinds of meeting file an assistant can upload: the ones that an MCP
 * tool then takes as a URL. link_decision takes a decision.
 */
export const MCP_UPLOAD_KINDS = ['agenda', 'recording', 'municipalMinutes', 'decision'] as const satisfies readonly UploadKind[];

export const createUploadUrlToolInput = z.object({
    cityId: z.string().min(1),
    kind: z.enum(MCP_UPLOAD_KINDS)
        .meta({ description: 'What the file is: the agenda of a meeting, the recording (video or audio) of a meeting, '
            + "municipalMinutes, the municipality's own verbatim minutes (πρακτικά) of a meeting, "
            + 'or a decision that is not on Diavgeia' }),
    identifier: z.string().regex(/^[a-z0-9-]{1,40}$/)
        .meta({ description: 'Names the file: the date of the meeting, e.g. "2026-10-15", or the date and the '
            + 'body, e.g. "2026-10-15-oikonomiki"; for a decision, its number, e.g. "116-2026". '
            + 'Lowercase letters a-z, digits and dashes only' }),
    meetingId: z.string().min(1).optional()
        .meta({ description: 'The meeting the file is for. Minutes need it, and then it names the file in place of '
            + 'identifier: the task server reads only the minutes that were uploaded for their meeting' }),
    format: z.enum(UPLOAD_FORMAT_NAMES)
        .meta({ description: 'The format of the file: pdf or docx for an agenda or minutes; pdf for a decision; mp4, mov or mkv for a video recording, mp3, wav, m4a or aac for an audio one. '
            + 'The answer carries the matching Content-Type' }),
    sizeBytes: uploadSizeBytes
        .meta({ description: 'The exact size of the file in bytes, e.g. from `wc -c < <file>`. It decides '
            + 'whether the file goes up in one PUT or in parts' }),
});
export type CreateUploadUrlToolArgs = z.output<typeof createUploadUrlToolInput>;

const completion = completeUploadRequestSchema.shape;
export const completeUploadToolInput = z.object({
    cityId: z.string().min(1),
    key: completion.key.meta({ description: 'The `key` from create_upload_url' }),
    uploadId: completion.uploadId.meta({ description: '`completion.uploadId` from create_upload_url' }),
    token: completion.token.meta({ description: '`completion.token` from create_upload_url' }),
    sizeBytes: completion.sizeBytes.meta({ description: 'The same size as in create_upload_url' }),
});
export type CompleteUploadToolArgs = z.output<typeof completeUploadToolInput>;

export const startTaskToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    type: z.enum(STARTABLE_MEETING_TASKS),
    force: z.boolean().default(false)
        .meta({ description: 'Run the step again although it already succeeded or is running. On transcribe this deletes the transcript' }),
    videoUrl: webUrl().optional()
        .meta({ description: 'transcribe only: the video to transcribe. Defaults to the youtubeUrl of the meeting. '
            + 'A URL passed here is STORED as the youtubeUrl of the meeting, which the public page embeds' }),
    fast: z.boolean().optional()
        .meta({ description: 'transcribe only: skip loudness normalization for a sooner transcript; the video keeps its original loudness' }),
    agendaUrl: webUrl().optional()
        .meta({ description: 'processAgenda only: the agenda PDF. Defaults to the agendaUrl of the meeting' }),
    municipalMinutesUrl: webUrl().optional()
        .meta({ description: "fixFromMinutes only: the municipality's minutes. Defaults to the municipalMinutesUrl of the meeting. "
            + 'A URL passed here is STORED on the meeting' }),
    additionalInstructions: z.string().min(1).optional()
        .meta({ description: 'summarize only: free-text guidance for the summary, e.g. what to pay attention to' }),
    lookupAdas: z.array(diavgeiaAda()).min(1).max(MAX_LOOKUP_ADAS).optional()
        .meta({ description: 'pollDecisions only: ΑΔΑ values to fetch from Diavgeia in addition to the poll, '
            + 'for decisions that the municipality filed under a unit that the poll does not search' }),
}).superRefine((args, ctx) => {
    // An option of another step would be dropped without a word,
    // and the caller would believe it was used.
    const belongsTo = {
        videoUrl: 'transcribe', fast: 'transcribe', agendaUrl: 'processAgenda', municipalMinutesUrl: 'fixFromMinutes',
        additionalInstructions: 'summarize', lookupAdas: 'pollDecisions',
    } as const;
    for (const [option, step] of Object.entries(belongsTo)) {
        if (args[option as keyof typeof belongsTo] !== undefined && args.type !== step) {
            ctx.addIssue({ code: 'custom', path: [option], message: `${option} applies to ${step} only` });
        }
    }
    if (args.type === 'pollDecisions' && args.force) {
        ctx.addIssue({ code: 'custom', path: ['force'], message: 'force does not apply to pollDecisions: a poll repeats without it' });
    }
});
export type StartTaskToolArgs = z.output<typeof startTaskToolInput>;

export const listTranscriptEditsToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    taskId: z.string().min(1).optional().meta({ description: 'The run whose edits to list' }),
});
export type ListTranscriptEditsToolArgs = z.output<typeof listTranscriptEditsToolInput>;

export const revertTranscriptEditToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    editId: z.string().min(1).meta({ description: 'The id of the edit, from list_transcript_edits' }),
});
export type RevertTranscriptEditToolArgs = z.output<typeof revertTranscriptEditToolInput>;

export const contractUsageToolInput = z.object({
    contractId: z.string().min(1).meta({ description: 'The id of the contract, from list_contracts' }),
    from: z.iso.date().optional()
        .meta({ description: 'First day of the period, YYYY-MM-DD. Default: the first day of the contract' }),
    to: z.iso.date().optional()
        .meta({ description: 'Last day of the period, YYYY-MM-DD. Default: the endDate of the contract, without its extension' }),
});
export type ContractUsageToolArgs = z.output<typeof contractUsageToolInput>;

export const listOffersToolInput = z.object({
    cityId: z.string().min(1).optional().meta({ description: 'Only the offers of this city. Default: every offer' }),
});
export type ListOffersToolArgs = z.output<typeof listOffersToolInput>;

const offerForm = offerFormSchema.shape;
const adamField = z.string().regex(ADAM_REGEX, { error: ADAM_FORMAT_MESSAGE });
const offerDayRule = 'YYYY-MM-DD, a calendar day in the time zone of the city (Europe/Athens for an offer with no city)';

/**
 * The terms of an offer that a tool may write. The limits of each term are
 * those of the offer form (offerFormSchema). Each tool makes them optional:
 * create_offer needs some of them, and update_offer changes only the ones
 * that the call holds.
 */
const offerTermsShape = {
    cityId: z.string().min(1).nullable().meta({ description: 'The city of the offer, from list_cities. null: an offer for no city on the site' }),
    recipientName: offerForm.recipientName.meta({ description: 'The name that the offer letter addresses, in the accusative, for example "Δήμο Δείγματος". Default on a new offer: the official name of the city' }),
    type: z.string().min(1).meta({ description: 'Default on a new offer: pilot' }),
    startDate: z.iso.date().meta({ description: `First day of the period, ${offerDayRule}` }),
    endDate: z.iso.date().meta({ description: `Last day of the period, ${offerDayRule}` }),
    platformPrice: offerForm.platformPrice.meta({ description: 'Price of the platform per month, EUR without VAT' }),
    ingestionPerHourPrice: offerForm.ingestionPerHourPrice.meta({ description: 'Price per hour of meeting, EUR without VAT' }),
    hoursToIngest: offerForm.hoursToIngest.meta({ description: 'The ceiling: the most hours of meetings that the offer covers' }),
    discountPercentage: offerForm.discountPercentage.meta({ description: '0 to 100, on the whole offer. Default on a new offer: 0' }),
    correctnessGuarantee: z.boolean().meta({ description: 'Whether a human reviews the transcripts, at the fixed price of the pricing version. Default on a new offer: false' }),
    hoursToGuarantee: offerForm.hoursToGuarantee.unwrap()
        .meta({ description: 'The hours that a human reviews; at most hoursToIngest. Default when the review starts: hoursToIngest' }),
    equipmentRentalPrice: offerForm.equipmentRentalPrice.unwrap().nullable()
        .meta({ description: 'Price of the equipment rental per month, EUR without VAT. null removes the rental: the price and the texts that the call does not set' }),
    equipmentRentalName: z.string().min(1).nullable().meta({ description: 'Short name of the equipment. null removes it' }),
    equipmentRentalDescription: z.string().min(1).nullable().meta({ description: 'Description of the equipment. null removes it' }),
    physicalPresenceHours: offerForm.physicalPresenceHours.unwrap().nullable()
        .meta({ description: 'The ceiling of hours of an operator at the meetings, at the fixed price of the pricing version. null or 0 removes it' }),
    physicalPresenceMinimumCharge: z.boolean().meta({ description: 'A meeting with an operator that lasts less than one hour is charged as one hour. Needs physicalPresenceHours' }),
    agreed: z.boolean().meta({ description: 'The municipality accepted the offer, with no ΑΔΑΜ yet. true makes the offer a contract' }),
    adam: adamField.nullable().meta({ description: 'The ΑΔΑΜ of the contract in ΚΗΜΔΗΣ, for example 26SYMV000000001. A value makes the offer a signed contract. null removes it' }),
    extendedUntil: z.iso.date().nullable()
        .meta({ description: `Last day of the extension (παράταση) of the contract, after endDate, ${offerDayRule}. null removes it` }),
    extensionAdam: adamField.nullable().meta({ description: 'The ΑΔΑΜ of the extension. null removes it' }),
};

/** The contact that the offer letter names. A read of an offer does not return it. */
const offerContactShape = {
    respondToName: offerForm.respondToName.meta({ description: 'Default on a new offer: the name of your account' }),
    respondToEmail: offerForm.respondToEmail.meta({ description: 'Default on a new offer: the email of your account' }),
    respondToPhone: offerForm.respondToPhone.meta({ description: 'Default on a new offer: the phone of your account' }),
};

const offerWriteFields = z.object({ ...offerTermsShape, ...offerContactShape }).partial();

export const createOfferToolInput = offerWriteFields
    .required({ startDate: true, endDate: true, platformPrice: true, ingestionPerHourPrice: true, hoursToIngest: true })
    .strict()
    .superRefine((args, ctx) => {
        if (!args.cityId && !args.recipientName) {
            ctx.addIssue({ code: 'custom', path: ['recipientName'], message: 'Pass cityId, recipientName or both' });
        }
    });
export type CreateOfferToolArgs = z.output<typeof createOfferToolInput>;

export const updateOfferToolInput = offerWriteFields.extend({
    offerId: z.string().min(1).meta({ description: 'The id of the offer, from list_offers or list_contracts' }),
}).strict().superRefine(({ offerId: _offerId, ...changes }, ctx) => {
    if (Object.values(changes).every(value => value === undefined)) {
        ctx.addIssue({ code: 'custom', message: 'Pass at least one term to change' });
    }
});
export type UpdateOfferToolArgs = z.output<typeof updateOfferToolInput>;

export const meetingDecisionsToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
});
export type MeetingDecisionsToolArgs = z.output<typeof meetingDecisionsToolInput>;

// The document fields of PUT …/decisions, so the tool and the route check a
// link the same way. The ΑΔΑ is not one of them: see ADA_NOT_TAKEN_MESSAGE.
const decisionDocument = decisionUpsertSchema.shape;
const linkDocumentFields = {
    pdfUrl: decisionDocument.pdfUrl.optional()
        .meta({ description: 'The PDF of a decision from the municipality\'s site, or the PDF of the decision that the subject '
            + 'holds, to correct its number. Link a Diavgeia decision by its candidateId' }),
    decisionNumber: decisionDocument.decisionNumber.meta({ description: 'The number that the decision carries, e.g. "171/2025"' }),
    protocolNumber: decisionDocument.protocolNumber,
    title: decisionDocument.title,
};

export const NO_DECISION_GIVEN_MESSAGE = 'Give a candidateId, or a pdfUrl with the decision number';

// A typed ΑΔΑ beside another PDF made a replace delete the decision and create
// it again, so the candidate behind it came back unresolved. A Diavgeia
// decision is linked through its candidate, which carries the ΑΔΑ.
export const ADA_NOT_TAKEN_MESSAGE = 'link_decision takes no ada. For a Diavgeia decision, start_task with '
    + 'pollDecisions and lookupAdas, read get_meeting_decisions when the poll ends, then link the candidate '
    + 'with candidateId';

// A strict object, so an ada is refused with the path to take, not stripped without a word.
export const linkDecisionToolInput = z.strictObject({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    subjectId: z.string().min(1).meta({ description: 'The subject that takes the decision' }),
    candidateId: z.string().min(1).optional()
        .meta({ description: 'A candidate of the meeting, from get_meeting_decisions. This is how a Diavgeia decision is linked. '
            + 'Leave it out to link a document by its URL' }),
    ...linkDocumentFields,
    replace: z.boolean().optional()
        .meta({ description: 'Replace the decision that the subject already holds. Without it, a subject with another decision is refused' }),
}, {
    error: issue => (issue.code === 'unrecognized_keys' && issue.keys.includes('ada') ? ADA_NOT_TAKEN_MESSAGE : undefined),
}).superRefine((args, ctx) => {
    // A link names its decision one way: a candidate, or a document.
    if (args.candidateId) {
        for (const key of Object.keys(linkDocumentFields) as (keyof typeof linkDocumentFields)[]) {
            if (args[key] !== undefined) {
                ctx.addIssue({ code: 'custom', path: [key], message: `${key} does not apply when candidateId is given` });
            }
        }
    } else if (!args.pdfUrl) {
        ctx.addIssue({ code: 'custom', path: ['candidateId'], message: NO_DECISION_GIVEN_MESSAGE });
    }
});
export type LinkDecisionToolArgs = z.output<typeof linkDecisionToolInput>;

/** One subject of a meeting: what get_decision_reading, reset_decision_reading and unlink_decision take. */
export const decisionSubjectToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    subjectId: z.string().min(1).meta({ description: 'A subject of the meeting, from get_meeting_decisions' }),
});
export type DecisionSubjectToolArgs = z.output<typeof decisionSubjectToolInput>;

export const dismissCandidateToolInput = z.object({
    cityId: z.string().min(1),
    meetingId: z.string().min(1),
    candidateId: z.string().min(1).meta({ description: 'A candidate of the meeting, from get_meeting_decisions' }),
    restore: z.boolean().optional().meta({ description: 'Bring back a dismissed candidate instead' }),
});
export type DismissCandidateToolArgs = z.output<typeof dismissCandidateToolInput>;

export const createCityToolInput = z.object({
    id: cityIdSchema.meta({ description: 'URL slug: lowercase letters a-z and dashes only, e.g. "chania"' }),
    name: citySettingFields.name,
    name_en: citySettingFields.name_en,
    name_municipality: citySettingFields.name_municipality,
    name_municipality_en: citySettingFields.name_municipality_en,
    timezone: citySettingFields.timezone,
    authorityType: baseCityFields.authorityType.default(AuthorityType.municipality)
        .meta({ description: 'municipality, or region for a regional authority (Περιφέρεια): its council and its committees' }),
    language: baseCityFields.language.optional()
        .meta({ description: 'The language the council speaks in its meetings. Omit for the default language of the realm; required in a realm whose UI is English' }),
    realm: z.enum(Realm).optional()
        .meta({ description: 'The realm (country) of the city. Omit for the realm of this domain' }),
    diavgeiaUid: citySettingFields.diavgeiaUid.optional(),
});
export type CreateCityToolArgs = z.output<typeof createCityToolInput>;

// The fields and rules of the topic form of /admin/topics.
const topicFields = createTopicSchema.shape;
export const MAX_TOPICS_PER_CALL = 50;

export const createTopicsToolInput = z.object({
    realm: topicFields.realm.meta({ description: 'The realm (country) whose taxonomy gets the topics. See list_realms' }),
    topics: z.array(z.object({
        name: topicFields.name.meta({ description: 'The name in the language of the realm\'s councils. '
            + 'processAgenda and summarize choose a topic for each subject by this name' }),
        name_en: topicFields.name_en.meta({ description: 'The name in English, for the English interface' }),
        colorHex: topicFields.colorHex.meta({ description: 'Colour as "#rrggbb", distinct from the other topics of the realm' }),
        icon: topicFields.icon.meta({ description: 'A lucide icon name, e.g. "landmark", "bus", "leaf"' }),
        description: topicFields.description.meta({ description: 'What the topic covers, with the local institutions and terms. '
            + 'The model reads it to choose a topic' }),
    })).min(1).max(MAX_TOPICS_PER_CALL).superRefine((topics, ctx) => refuseDuplicateKeys(ctx, topics, {
        path: [], field: 'name', keysOf: topicLabelKeys,
        message: (topic, first) => `"${topic.name}" (${topic.name_en}) shares a name or English name with topics[${first}]. `
            + 'The search finds a topic by either, so each must be different',
    })),
});
export type CreateTopicsToolArgs = z.output<typeof createTopicsToolInput>;

export const inspectMediaToolInput = z.object({ url: webUrl() });
export type InspectMediaToolArgs = z.output<typeof inspectMediaToolInput>;

// The fields of the body form of the admin page, in the form a machine client sends them.
const bodyFields = {
    name: baseAdministrativeBodyFields.name.meta({ description: 'The name in the language of the city, e.g. "Δημοτική Επιτροπή"' }),
    name_en: baseAdministrativeBodyFields.name_en.meta({ description: 'The name in English, e.g. "Municipal Committee"' }),
    type: baseAdministrativeBodyFields.type
        .meta({ description: 'council (the municipal or regional council), committee (e.g. the municipal committee), community (a local community), or youthCouncil. A region has a council and committees only' }),
    tier: bodyTierSchema
        .meta({ description: 'primary: the meetings of the body show in every default list. secondary: they show only when a reader asks for them. A new body takes the default of its type: youthCouncil is secondary, every other type primary' }),
    notificationBehavior: notificationBehaviorSchema
        .meta({ description: 'NOTIFICATIONS_APPROVAL: the notifications of a meeting wait for an admin. NOTIFICATIONS_AUTO: they go at once. NOTIFICATIONS_DISABLED: none. A new body takes APPROVAL, or DISABLED for a secondary body' }),
    youtubeChannelUrl: youtubeChannelUrlValue
        .meta({ description: 'The YouTube channel that streams the meetings of the body, e.g. https://www.youtube.com/@handle' }),
    diavgeiaUnitIds: z.array(diavgeiaUnitIdValue)
        .meta({ description: 'Greece: the Diavgeia units that publish the decisions of the body, each "unit" or "unit:signer". Replaces the whole list' }),
    place: bodyPlaceValue.min(1).meta({ description: 'The hall where the body meets as a rule. The place of a meeting overrides it' }),
};

export const createAdministrativeBodyToolInput = z.object({
    cityId: z.string().min(1),
    name: bodyFields.name,
    name_en: bodyFields.name_en,
    type: bodyFields.type,
    tier: bodyFields.tier.optional(),
    notificationBehavior: bodyFields.notificationBehavior.optional(),
    youtubeChannelUrl: bodyFields.youtubeChannelUrl.optional(),
    diavgeiaUnitIds: bodyFields.diavgeiaUnitIds.optional(),
    place: bodyFields.place.optional(),
}).strict();
export type CreateAdministrativeBodyToolArgs = z.output<typeof createAdministrativeBodyToolInput>;

// The words of the conventions form, so that an assistant reads what a person reads there.
const conventionsText = catalogText({ messages: enAdmin, namespace: 'conventions' });
const CONVENTION_WORDS = [
    ...Object.entries(CONVENTION_FIELDS).map(([field, values]) => `${field} (${conventionsText(`${field}.fieldLabel`)}): `
        + values.map(value => `${value} = ${conventionsText(`${field}.${value}.description`)}`).join(' ')),
    ...CONVENTION_FLAGS.map(flag => `${flag}: ${conventionsText(`${flag}.description`)}`),
].join('\n');

/** The conventions of a body as a person confirms them. The server writes the version and who confirmed them. */
const decisionConventionsToolInput = decisionConventionsRecordSchema
    .omit({ version: true, provenance: true })
    .extend({
        // Optional in the stored record only for old rows: an omission here would drop the stored value.
        listOmitsSecretary: z.boolean(),
        notes: z.string().max(1000).optional()
            .meta({ description: 'Pasted into the prompt that reads each decision of the body. Only what the other fields cannot say' }),
        survey: z.object({ profiledAt: z.iso.date(), documentsSampled: z.number().int().positive() }).strict().optional()
            .meta({ description: 'The survey behind the values: its date and how many documents it read. Omit it to keep the stored one' }),
    })
    .strict()
    .meta({ description: 'What the decision documents of the body state, and how. Replaces the values of the record. Read them in the admin block of get_city, '
        + 'and send them all: notes that you leave out are lost. Do not send `version` or `provenance`: the server writes them.'
        + `\n${CONVENTION_WORDS}` });

export const updateAdministrativeBodyToolInput = z.object({
    cityId: z.string().min(1),
    bodyId: z.string().min(1).meta({ description: 'The id of the body, from get_city' }),
    name: bodyFields.name.optional(),
    name_en: bodyFields.name_en.optional(),
    type: bodyFields.type.optional(),
    tier: bodyFields.tier.optional(),
    notificationBehavior: bodyFields.notificationBehavior.optional(),
    youtubeChannelUrl: clearable(bodyFields.youtubeChannelUrl).optional(),
    diavgeiaUnitIds: bodyFields.diavgeiaUnitIds.optional(),
    place: clearable(bodyFields.place).optional(),
    decisionConventions: decisionConventionsToolInput.optional(),
}).strict().refine(({ cityId, bodyId, ...changes }) => Object.values(changes).some(value => value !== undefined), {
    error: 'Pass at least one field to change.',
});
export type UpdateAdministrativeBodyToolArgs = z.output<typeof updateAdministrativeBodyToolInput>;

export const listHeldEmailsToolInput = z.object({
    before: z.string().optional().describe('The nextBefore of the last answer, for the emails before it'),
    limit: z.number().int().min(1).max(50).optional().describe('How many emails to list; 50 by default'),
});
export type ListHeldEmailsToolArgs = z.infer<typeof listHeldEmailsToolInput>;

export const getHeldEmailToolInput = z.object({
    id: z.string().describe('The id from list_held_emails'),
});
export type GetHeldEmailToolArgs = z.infer<typeof getHeldEmailToolInput>;
