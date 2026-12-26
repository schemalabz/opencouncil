import * as z from 'zod';
import { sessionAuthRequirement, cityIdParam, meetingIdParam, editAuthResponses, errorResponseOf, invalidRequestResponse, lifecycleRuleResponse, type Paths } from '@/lib/openapi/registry';
import { AdministrativeBodySchema, CityWithGeometrySchema, PartyWithPeopleSchema, PersonWithRolesSchema } from '@/lib/openapi/entities';
import { baseMeetingFields, meetingListQuerySchema, meetingSchema } from '@/lib/zod-schemas/meeting';

// --- Response Schemas ---

// Matches CouncilMeetingWithAdminBody — the shape returned by create/edit/get handlers.
// The admin responses carry the legacy stored name, which nothing writes. The
// public list carries the display name in `name`/`name_en`.
const MeetingSchema = z.object({
    id: z.string(),
    name: z.string().nullable().meta({ description: 'In public responses, the name to print on its own: the body, the title and the date («Δημοτικό Συμβούλιο · 3η Τακτική · 12/03/2026»), or the legacy stored name of a meeting without a kind. In admin responses, the legacy stored name, which nothing writes and which can be null. Requests take no name.' }),
    name_en: z.string().nullable(),
    title: z.string().optional().meta({ description: 'Public responses only: the short title («3η Τακτική»), for a place that shows the body and the date next to it.' }),
    title_en: z.string().optional(),
    dateTime: z.iso.datetime(),
    cityId: z.string(),
    youtubeUrl: z.string().nullable(),
    agendaUrl: z.string().nullable(),
    municipalMinutesUrl: z.string().nullable().optional().meta({ description: "Admin responses only: the municipality's own verbatim minutes, when the meeting is backfilled from them. A municipality can hand over minutes it does not publish." }),
    videoUrl: z.string().nullable(),
    audioUrl: z.string().nullable(),
    released: z.boolean(),
    muxPlaybackId: z.string().nullable(),
    calendarEventId: z.string().nullable().meta({ description: 'ID of the Google Calendar event of the meeting.' }),
    administrativeBodyId: z.string().nullable(),
    administrativeBody: AdministrativeBodySchema.nullable(),
    scheduleStatus: baseMeetingFields.scheduleStatus,
    scheduleStatusReason: baseMeetingFields.scheduleStatusReason.nullable(),
    kind: baseMeetingFields.kind.nullable().meta({ description: 'Null: the record states no single kind. The invitation is not read yet, or the record holds several meetings.' }),
    urgent: baseMeetingFields.urgent,
    sessionNumber: baseMeetingFields.sessionNumber.nullable(),
    format: baseMeetingFields.format.nullable().meta({ description: 'Null: not stated yet. The meeting is expected as usual, with a recording, in the hall of its body.' }),
    closedToPublic: baseMeetingFields.closedToPublic,
    noRecording: baseMeetingFields.noRecording,
    place: baseMeetingFields.place.nullable().meta({ description: 'In public responses, the place of the meeting or else of its body.' }),
    continuationOfId: z.string().nullable().optional().meta({ description: 'Admin responses only.' }),
    postponedFromId: baseMeetingFields.postponedFromId.nullable().optional().meta({ description: 'Admin responses only. Public responses carry postponedFromDate instead.' }),
    hiddenByPostponement: z.boolean().optional().meta({ description: 'Admin responses only.' }),
    postponedFromDate: z.iso.datetime().nullable().optional().meta({ description: 'Public responses only: the date for which the meeting was first scheduled, when it replaces a postponed meeting.' }),
    decisionsTableProtocolNumber: z.string().nullable().meta({ description: 'The protocol number that the council office gives the decisions table (πίνακας αποφάσεων) of the meeting.' }),
    noOutOfAgendaItems: z.boolean().meta({ description: 'The council office stated that the meeting took up no item out of the agenda.' }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
}).meta({ id: 'Meeting' });

// The list endpoint returns the WithSubjects variant (CouncilMeetingWithAdminBodyAndSubjects).
// subjects have a rich shape; documented as an opaque array here.
const MeetingWithSubjectsSchema = MeetingSchema.extend({
    subjects: z.array(z.unknown()),
}).meta({ id: 'MeetingWithSubjects' });

// POST additionally returns processAgendaStatus when processAgenda was requested.
const MeetingCreatedSchema = MeetingSchema.extend({
    processAgendaStatus: z.string().optional(),
}).meta({ id: 'MeetingCreated' });

const MeetingDataSchema = z.object({
    meeting: MeetingSchema,
    transcriptHiddenForReview: z.boolean(),
    notificationsDisabled: z.boolean().meta({ description: 'The body of the meeting sends no notifications.' }),
    transcript: z.array(z.unknown()),
    speakerTags: z.array(z.unknown()),
    people: z.array(PersonWithRolesSchema),
    parties: z.array(PartyWithPeopleSchema),
    subjects: z.array(z.unknown()),
    city: CityWithGeometrySchema,
    taskStatus: z.unknown(),
}).meta({ id: 'MeetingData' });

// --- Request Schemas ---

const CreateMeetingSchema = meetingSchema.meta({ id: 'CreateMeeting' });

// Update reuses the same source but drops the create-only fields the PUT handler
// ignores: meetingId (identified by the URL) and processAgenda (POST-only trigger).
const UpdateMeetingSchema = meetingSchema.omit({ meetingId: true, processAgenda: true }).meta({ id: 'UpdateMeeting' });

// --- Routes ---

export const meetingsPaths: Paths = {
    '/api/cities/{cityId}/meetings': {
        get: {
            summary: 'List meetings for a city',
            description: 'Returns the released meetings of the given city, ordered by date descending. '
                + 'With includeUnreleased=true, an authorized caller also gets the unreleased ones, '
                + 'of every tier when it passes no tier.',
            tags: ['Meetings'],
            requestParams: { path: cityIdParam, query: meetingListQuerySchema },
            responses: {
                200: {
                    description: 'List of meetings',
                    content: { 'application/json': { schema: z.array(MeetingWithSubjectsSchema) } },
                },
                400: invalidRequestResponse('Invalid query parameters'),
                ...editAuthResponses,
                500: errorResponseOf('Server error'),
            },
        },
        post: {
            summary: 'Create a meeting',
            description: 'Creates a new council meeting for the given city. Requires an admin of the city or of the meeting\'s administrative body.',
            tags: ['Meetings'],
            security: sessionAuthRequirement,
            requestParams: { path: cityIdParam },
            requestBody: {
                required: true,
                content: { 'application/json': { schema: CreateMeetingSchema } },
            },
            responses: {
                201: {
                    description: 'Meeting created',
                    content: { 'application/json': { schema: MeetingCreatedSchema } },
                },
                400: invalidRequestResponse('Invalid meeting data'),
                ...editAuthResponses,
                409: errorResponseOf('A meeting with the given meetingId already exists'),
                422: lifecycleRuleResponse,
            },
            'x-access-level': 'admin',
        },
    },
    '/api/cities/{cityId}/meetings/{meetingId}': {
        get: {
            summary: 'Get a meeting',
            description: 'Returns full meeting data including transcript, people, parties, and subjects. Transcript is omitted when hidden for review.',
            tags: ['Meetings'],
            requestParams: { path: meetingIdParam },
            responses: {
                200: {
                    description: 'Full meeting data',
                    content: { 'application/json': { schema: MeetingDataSchema } },
                },
                404: errorResponseOf('Meeting not found'),
                500: errorResponseOf('Server error'),
            },
        },
        put: {
            summary: 'Update a meeting',
            description: 'Updates an existing meeting. Requires an admin of the city or of the meeting\'s administrative body. '
                + 'A move to another body needs the same right on that body.',
            tags: ['Meetings'],
            security: sessionAuthRequirement,
            requestParams: { path: meetingIdParam },
            requestBody: {
                required: true,
                content: { 'application/json': { schema: UpdateMeetingSchema } },
            },
            responses: {
                200: {
                    description: 'Updated meeting',
                    content: { 'application/json': { schema: MeetingSchema } },
                },
                400: invalidRequestResponse('Invalid meeting data'),
                ...editAuthResponses,
                404: errorResponseOf('Meeting not found'),
                422: lifecycleRuleResponse,
                500: errorResponseOf('Server error'),
            },
            'x-access-level': 'admin',
        },
    },
};
