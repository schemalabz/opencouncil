import type { AdministrativeBody, Prisma } from '@prisma/client';
import { selectOf } from '@/lib/utils/pickFields';
import type { DecisionConventions } from '@/lib/decisionConventions';

/**
 * The fields of an administrative body that anyone may read.
 *
 * The rest of the row holds the municipality's settings for the body: its
 * notification behaviour, whether an unreviewed transcript shows, its Diavgeia
 * scopes and its decision conventions. Only an admin of the city, an admin of
 * the body and the server's own tasks read those, as they alone read the
 * document send settings of the body.
 *
 * `youtubeChannelUrl` is the municipality's public channel. The meeting page,
 * the embed card and the notification page link to it. `place` is the hall
 * where the body meets as a rule: the meeting page shows it when the meeting
 * has no place of its own.
 */
export const publicAdministrativeBodySelect = {
    id: true,
    name: true,
    name_en: true,
    type: true,
    tier: true,
    cityId: true,
    youtubeChannelUrl: true,
    place: true,
} satisfies Prisma.AdministrativeBodySelect;

export type PublicAdministrativeBody = Prisma.AdministrativeBodyGetPayload<{
    select: typeof publicAdministrativeBodySelect;
}>;

/**
 * The relation argument for a public read that includes a body: write
 * `administrativeBody: publicAdministrativeBodyRelation`, never `true`.
 */
export const publicAdministrativeBodyRelation = {
    select: publicAdministrativeBodySelect,
} satisfies Prisma.AdministrativeBodyDefaultArgs;

/**
 * The settings of a body that the meeting's admin page and decisions page
 * read. Both pages are for an admin of the city or of the meeting's body
 * only, so these fields never travel with the public meeting.
 */
export const administrativeBodySettingsSelect = {
    id: true,
    notificationBehavior: true,
    diavgeiaUnitIds: true,
    decisionConventions: true,
} satisfies Prisma.AdministrativeBodySelect;

/** The settings of a body, with the conventions parsed as in AdministrativeBodyWithSettings. */
export type AdministrativeBodySettings = Omit<
    Prisma.AdministrativeBodyGetPayload<{ select: typeof administrativeBodySettingsSelect }>,
    'decisionConventions'
> & {
    decisionConventions: DecisionConventions | null;
};

/**
 * The fields of a body that an editor may change and that every editor
 * surface returns, in one list: the stored select, the select of the MCP
 * server and {@link ADMINISTRATIVE_BODY_WRITE_KEYS} read it, so a new field
 * reaches all three. The city and the decision conventions are not in it: a
 * body never moves to another city, and the conventions have their own writer.
 */
export const ADMINISTRATIVE_BODY_EDIT_KEYS = [
    'name', 'name_en', 'type', 'tier', 'notificationBehavior', 'showUnreviewedTranscript', 'youtubeChannelUrl', 'diavgeiaUnitIds', 'place',
] as const satisfies ReadonlyArray<keyof AdministrativeBody>;

export type AdministrativeBodyEditKey = (typeof ADMINISTRATIVE_BODY_EDIT_KEYS)[number];

/**
 * The fields that a write of a body takes: the fields of
 * {@link ADMINISTRATIVE_BODY_EDIT_KEYS} and the stored name of the secretary
 * (#1050). The name is personal data of a municipal employee, so it is in no
 * select of this file: only the body form of an admin of the city sends it,
 * and only the whole row of {@link AdministrativeBodyWithSettings} and the
 * minutes read it.
 */
export const ADMINISTRATIVE_BODY_WRITE_KEYS = [
    ...ADMINISTRATIVE_BODY_EDIT_KEYS, 'secretaryName',
] as const satisfies ReadonlyArray<keyof AdministrativeBody>;

/** The fields of a body that an editor may change. */
export type AdministrativeBodyEdit = Partial<Pick<AdministrativeBody, (typeof ADMINISTRATIVE_BODY_WRITE_KEYS)[number]>>;

/**
 * The fields of a body that an admin of the body may change (#828, #829), in
 * one list: the contacts type and the update row read it.
 */
export const ADMINISTRATIVE_BODY_CONTACT_KEYS = [
    'youtubeChannelUrl', 'notificationBehavior',
] as const satisfies ReadonlyArray<AdministrativeBodyEditKey>;

export type AdministrativeBodyContactsEdit = Partial<Pick<AdministrativeBody, (typeof ADMINISTRATIVE_BODY_CONTACT_KEYS)[number]>>;

/** The fields that an editor may change, as a select and as a pick mask of a response schema. */
export const administrativeBodyEditSelect = selectOf(ADMINISTRATIVE_BODY_EDIT_KEYS) satisfies Prisma.AdministrativeBodySelect;

/** The city of a body and the fields that an editor may change, as stored before a write. */
export const storedAdministrativeBodySelect = {
    cityId: true,
    ...administrativeBodyEditSelect,
} satisfies Prisma.AdministrativeBodySelect;

export type StoredAdministrativeBody = Prisma.AdministrativeBodyGetPayload<{
    select: typeof storedAdministrativeBodySelect;
}>;

/** Each body of a city with the fields that an editor may change and its conventions, for the editors of the city. */
export const editableAdministrativeBodySelect = {
    id: true,
    decisionConventions: true,
    ...administrativeBodyEditSelect,
} satisfies Prisma.AdministrativeBodySelect;

/** The conventions are the parsed record, as in AdministrativeBodyWithSettings. */
export type EditableAdministrativeBody = Omit<Prisma.AdministrativeBodyGetPayload<{
    select: typeof editableAdministrativeBodySelect;
}>, 'decisionConventions'> & {
    decisionConventions: DecisionConventions | null;
};

/**
 * A whole AdministrativeBody row as the editor reads and writes answer it. The
 * conventions are the parsed record, with the current anchor names, or null.
 */
export type AdministrativeBodyWithSettings = Omit<AdministrativeBody, 'decisionConventions'> & {
    decisionConventions: DecisionConventions | null;
};

/**
 * A public body with the one fact of its settings that a reader acts on:
 * whether its meetings send updates (#829). The signup reads it. It carries
 * the fact, not the notification behaviour: whether a notification waits for
 * an approval is the municipality's own setting.
 */
export type PublicAdministrativeBodyWithUpdates = PublicAdministrativeBody & { sendsUpdates: boolean };
