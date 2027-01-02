// Not a Server Action module: a browser reaches the one read it needs through
// src/lib/actions/administrativeBodies.ts, and the API routes check their
// input with zod.
import "server-only";
import { AdministrativeBodyType, NotificationBehavior, Prisma, Realm } from '@prisma/client';
import prisma from "./prisma";
import { createCache } from "../cache/index";
import { revalidateAfterResponse } from "@/lib/cache/afterResponse";
import { cityListTags } from "./cityListing";
import { withRight, withUserAuthorizedToEdit } from "../auth";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/api/errors";
import { PUBLIC_CITY_WHERE } from "@/lib/cityStatus";
import { getActiveRoleCondition } from "@/lib/utils/roles";
import type { DirectoryBodyType } from "@/lib/realm";
import { parseDecisionConventions } from "@/lib/decisionConventions";
import {
    ADMINISTRATIVE_BODY_CONTACT_KEYS,
    ADMINISTRATIVE_BODY_WRITE_KEYS,
    administrativeBodySettingsSelect,
    editableAdministrativeBodySelect,
    publicAdministrativeBodySelect,
    storedAdministrativeBodySelect,
    type AdministrativeBodyContactsEdit,
    type AdministrativeBodyEdit,
    type AdministrativeBodySettings,
    type AdministrativeBodyWithSettings,
    type EditableAdministrativeBody,
    type PublicAdministrativeBody,
    type PublicAdministrativeBodyWithUpdates,
    type StoredAdministrativeBody,
} from "./types/administrativeBody";
import { replaceDocumentSendSettings } from "./documentSends";
import type { DocumentSendSettingInput } from "@/lib/zod-schemas/administrativeBody";
import { bodySendsUpdates, isSecondaryBody, newAdministrativeBodyData, tierNeedsSuperadmin, type NewAdministrativeBody } from "@/lib/utils/bodyTier";
import { authorityAllowsBodyType, bodyTypeRefusal } from "@/lib/utils/authority";
import { definedFields } from "@/lib/utils/pickFields";
import {
    administrativeBodyWithSendSettingsInclude,
    bodyContactsSelect,
    type AdministrativeBodyWithSendSettings,
    type BodyContacts,
} from "./types/documentSend";

/**
 * The row with its stored conventions read through parseDecisionConventions.
 * A row imported before 2026-09-14 holds older anchor names. The editor reads
 * and writes answer the current names, which the spec documents and the
 * forms and pages read without a second parse.
 */
export function withParsedConventions<T extends { decisionConventions: Prisma.JsonValue }>(body: T): Omit<T, 'decisionConventions'> & Pick<AdministrativeBodyWithSettings, 'decisionConventions'> {
    return { ...body, decisionConventions: parseDecisionConventions(body.decisionConventions) };
}

/**
 * Every administrative body of a city with all its settings (Diavgeia units,
 * conventions, and the document send settings, which hold the addresses of
 * the back office), for the body form. Throws unless the session edits the
 * city. A public read uses {@link getPublicAdministrativeBodiesForCity}.
 */
export async function getAdministrativeBodiesForCity(cityId: string): Promise<AdministrativeBodyWithSendSettings[]> {
    await withUserAuthorizedToEdit({ cityId });
    try {
        const administrativeBodies = await prisma.administrativeBody.findMany({
            where: { cityId },
            include: administrativeBodyWithSendSettingsInclude,
            orderBy: [
                { type: 'asc' },
                { name: 'asc' },
            ],
        });
        return administrativeBodies.map(withParsedConventions);
    } catch (error) {
        console.error('Error fetching administrative bodies:', error);
        throw new Error('Failed to fetch administrative bodies');
    }
}

/**
 * What the page of a body shows everyone: the public fields (with the hall it
 * sits in and its channel), and how many public meetings it has held.
 */
export const bodyPageSelect = {
    ...publicAdministrativeBodySelect,
    // Read on the server only: getBodyPageRow turns it into sendsUpdates.
    notificationBehavior: true,
    _count: { select: { meetings: { where: { released: true } } } },
} satisfies Prisma.AdministrativeBodySelect;

/**
 * The body as its page shows it to everyone. Of the notification behaviour it
 * carries only whether the body sends updates (#829): the page offers the
 * follow of a secondary body by it.
 */
export type BodyPageRow = Omit<Prisma.AdministrativeBodyGetPayload<{ select: typeof bodyPageSelect }>, 'notificationBehavior'> & {
    sendsUpdates: boolean;
};

/** The body for its page. Null when the body does not exist or belongs to another city. */
export async function getBodyPageRow(cityId: string, bodyId: string): Promise<BodyPageRow | null> {
    const row = await prisma.administrativeBody.findFirst({ where: { id: bodyId, cityId }, select: bodyPageSelect });
    if (!row) return null;
    const { notificationBehavior, ...body } = row;
    return { ...body, sendsUpdates: bodySendsUpdates(notificationBehavior) };
}

/** The settings that an admin of the body may change (#828, #874, #829). Gated on the body. */
export async function getAdministrativeBodyContacts(cityId: string, bodyId: string): Promise<BodyContacts | null> {
    await withUserAuthorizedToEdit({ cityId, administrativeBodyId: bodyId });
    return prisma.administrativeBody.findFirst({
        where: { id: bodyId, cityId },
        select: bodyContactsSelect,
    });
}

/**
 * Every administrative body of a city, with the fields anyone may read. The
 * public twin of {@link getAdministrativeBodiesForCity}.
 */
export async function getPublicAdministrativeBodiesForCity(cityId: string): Promise<PublicAdministrativeBody[]> {
    try {
        return await prisma.administrativeBody.findMany({
            where: { cityId },
            select: publicAdministrativeBodySelect,
            orderBy: [
                { type: 'asc' },
                { name: 'asc' },
            ],
        });
    } catch (error) {
        console.error('Error fetching administrative bodies:', error);
        throw new Error('Failed to fetch administrative bodies');
    }
}

/**
 * Every administrative body of a city with the fields that an editor may
 * change and its decision conventions. No access check: for callers that have
 * done their own (get_city of the MCP, for an editor of the city).
 */
export async function getEditableAdministrativeBodiesDirect(cityId: string): Promise<EditableAdministrativeBody[]> {
    const bodies = await prisma.administrativeBody.findMany({
        where: { cityId },
        select: editableAdministrativeBodySelect,
        orderBy: [
            { type: 'asc' },
            { name: 'asc' },
        ],
    });
    return bodies.map(withParsedConventions);
}

/**
 * Administrative bodies that have at least one released (public) meeting.
 * Used by public surfaces (e.g. the embed widget configurator) so the body
 * filter only offers bodies a visitor could actually see meetings for.
 *
 * Public fields only: a browser reaches this through a Server Action that takes
 * any city id, and the meetings tab hands the result to a Client Component. Of
 * the notification behaviour, a row carries only whether the body sends
 * updates, which the signup reads (#829).
 */
export async function getAdministrativeBodiesWithPublicMeetings(cityId: string): Promise<PublicAdministrativeBodyWithUpdates[]> {
    try {
        const bodies = await prisma.administrativeBody.findMany({
            where: {
                cityId,
                meetings: { some: { released: true } },
            },
            select: { ...publicAdministrativeBodySelect, notificationBehavior: true },
            orderBy: [
                { type: 'asc' },
                { name: 'asc' },
            ],
        });
        return bodies.map(({ notificationBehavior, ...body }) => ({ ...body, sendsUpdates: bodySendsUpdates(notificationBehavior) }));
    } catch (error) {
        console.error('Error fetching administrative bodies with public meetings:', error);
        throw new Error('Failed to fetch administrative bodies');
    }
}

/**
 * The ids of the secondary bodies of a realm. The search index holds the id of
 * a body and not its tier, so search reads the tier through these ids (see
 * searchTierFilter). The paths that change the set refresh the city lists: a
 * new secondary body, a change of tier, and a city that changes realm.
 */
export async function getSecondaryBodyIdsCached(realm: Realm): Promise<string[]> {
    return createCache(
        async () => (await prisma.administrativeBody.findMany({
            where: { tier: 'secondary', city: { realm } },
            select: { id: true },
        })).map(body => body.id),
        ['administrativeBodies', 'secondary', realm],
        { revalidate: 900, tags: cityListTags(realm) },
    )();
}

/**
 * The settings of the body that holds a meeting, for the meeting's admin page
 * and decisions page. Throws unless the session holds a role on the meeting:
 * every role reads the drafts. Null when the meeting has no body.
 */
export async function getMeetingBodySettings(cityId: string, meetingId: string): Promise<AdministrativeBodySettings | null> {
    await withRight('drafts.read', { cityId, councilMeetingId: meetingId });
    const meeting = await prisma.councilMeeting.findUnique({
        where: { cityId_id: { cityId, id: meetingId } },
        select: { administrativeBody: { select: administrativeBodySettingsSelect } },
    });
    return meeting?.administrativeBody ? withParsedConventions(meeting.administrativeBody) : null;
}

/**
 * The stored name of the secretary of a body (#1050), for the signature block
 * of the minutes. The secretary of a committee is a municipal employee, not a
 * person of the public record: the minutes are the only reader besides the body
 * form. The caller authorizes, as for the rest of the minutes.
 */
export async function getBodySecretaryName(bodyId: string): Promise<string | null> {
    const body = await prisma.administrativeBody.findUnique({ where: { id: bodyId }, select: { secretaryName: true } });
    return body?.secretaryName ?? null;
}

/**
 * A region has a council and committees only (#993): a write does not give it
 * a body of another type. authorityAllowsBodyType holds the rule.
 */
async function withBodyTypeAllowed(cityId: string, type: AdministrativeBodyType): Promise<void> {
    const city = await prisma.city.findUnique({ where: { id: cityId }, select: { authorityType: true } });
    if (!city) throw new NotFoundError('City not found');
    if (!authorityAllowsBodyType(city, type)) {
        throw new BadRequestError(bodyTypeRefusal(city, type));
    }
}

/**
 * The template of a document and the days that its minutes wait are for a
 * superadmin only (#1036). A request from any other person that names one of
 * them is refused, whatever its value: the form of a city admin or a body
 * admin never sends them.
 */
async function withSuperadminForDocumentFields(settings: DocumentSendSettingInput[] | undefined): Promise<void> {
    if (settings?.some(setting => setting.templateId !== undefined || setting.maxWaitDays !== undefined)) {
        await withUserAuthorizedToEdit({});
    }
}

/**
 * Create a body with no auth check, for a caller that has already authorized
 * the write: {@link createAdministrativeBody} after its session gate, and the
 * MCP admin tools, which carry a token instead of a session.
 */
export async function createAdministrativeBodyDirect(
    body: NewAdministrativeBody,
    documentSendSettings?: DocumentSendSettingInput[],
): Promise<AdministrativeBodyWithSettings> {
    await withBodyTypeAllowed(body.cityId, body.type);
    try {
        // One transaction: a body is never left without the settings its request carried
        const created = await prisma.$transaction(async (tx) => {
            const row = await tx.administrativeBody.create({ data: newAdministrativeBodyData(body) });
            if (documentSendSettings) await replaceDocumentSendSettings(tx, row.id, documentSendSettings);
            return row;
        });
        return withParsedConventions(created);
    } catch (error) {
        console.error('Error creating administrative body:', error);
        throw new Error('Failed to create administrative body');
    }
}

export async function createAdministrativeBody(
    body: NewAdministrativeBody,
    documentSendSettings?: DocumentSendSettingInput[],
): Promise<AdministrativeBodyWithSettings> {
    await withUserAuthorizedToEdit({ cityId: body.cityId });
    if (tierNeedsSuperadmin(newAdministrativeBodyData(body), null)) await withUserAuthorizedToEdit({});
    await withSuperadminForDocumentFields(documentSendSettings);
    return createAdministrativeBodyDirect(body, documentSendSettings);
}

async function getStoredBody(id: string): Promise<StoredAdministrativeBody> {
    const stored = await prisma.administrativeBody.findUnique({ where: { id }, select: storedAdministrativeBodySelect });
    if (!stored) throw new NotFoundError('Administrative body not found');
    return stored;
}

/**
 * Update a body with no auth check, for a caller that has already authorized
 * the write: {@link editAdministrativeBody} after its session gate, and the
 * MCP admin tools. A field that the edit leaves out keeps its stored value.
 * Returns the stored fields before the write with the updated body, so the
 * caller refreshes what a change of tier or type moves and can report the
 * change. A caller that read the body to authorize passes that row as
 * `stored`, so the check and the write read the same row.
 */
export async function editAdministrativeBodyDirect(
    id: string,
    edit: AdministrativeBodyEdit,
    documentSendSettings?: DocumentSendSettingInput[],
    stored?: StoredAdministrativeBody,
): Promise<{ before: StoredAdministrativeBody; body: AdministrativeBodyWithSettings }> {
    const before = stored ?? await getStoredBody(id);
    // A body keeps the type it has: only a change of type meets the rule.
    if (edit.type !== undefined && edit.type !== before.type) await withBodyTypeAllowed(before.cityId, edit.type);
    const data = definedFields(edit, ADMINISTRATIVE_BODY_WRITE_KEYS);
    try {
        const updated = await prisma.$transaction(async (tx) => {
            const row = await tx.administrativeBody.update({
                where: { id },
                data,
            });
            if (documentSendSettings) await replaceDocumentSendSettings(tx, id, documentSendSettings);
            return row;
        });
        return { before, body: withParsedConventions(updated) };
    } catch (error) {
        console.error('Error editing administrative body:', error);
        throw new Error('Failed to edit administrative body');
    }
}

export async function editAdministrativeBody(
    id: string,
    edit: AdministrativeBodyEdit,
    documentSendSettings?: DocumentSendSettingInput[],
): Promise<{ before: StoredAdministrativeBody; body: AdministrativeBodyWithSettings }> {
    const stored = await getStoredBody(id);
    await withUserAuthorizedToEdit({ cityId: stored.cityId });
    if (tierNeedsSuperadmin({ type: edit.type ?? stored.type, tier: edit.tier ?? stored.tier }, stored)) await withUserAuthorizedToEdit({});
    await withSuperadminForDocumentFields(documentSendSettings);
    return editAdministrativeBodyDirect(id, edit, documentSendSettings, stored);
}

/**
 * Set the notification setting of many bodies in one write, for the
 * Configuration tab of /admin/notifications (#1032). For a superadmin only:
 * the bodies can be in any city of any realm. An unknown id stops the write,
 * also when the body goes away between the read and the write, so the answer
 * is never a partial change.
 *
 * The setting moves no content, so only the cached body lists of the cities
 * learn it. The release of a meeting and Notis read the stored setting.
 */
export async function setNotificationBehavior(
    bodyIds: string[],
    notificationBehavior: NotificationBehavior,
): Promise<{ updated: number }> {
    await withUserAuthorizedToEdit({});
    const ids = [...new Set(bodyIds)];
    const bodies = await prisma.$transaction(async (tx) => {
        const found = await tx.administrativeBody.findMany({ where: { id: { in: ids } }, select: { cityId: true } });
        if (found.length !== ids.length) throw new NotFoundError('Administrative body not found');

        const { count } = await tx.administrativeBody.updateMany({ where: { id: { in: ids } }, data: { notificationBehavior } });
        if (count !== ids.length) throw new NotFoundError('Administrative body not found');
        return found;
    });

    revalidateAfterResponse({ tags: [...new Set(bodies.map(body => `city:${body.cityId}:administrativeBodies`))] });
    return { updated: ids.length };
}

/**
 * The settings a body admin may change (#828): where the body's recordings
 * live, and which documents its back office receives (#874). On a secondary
 * body (#829), whether its meetings send updates to the readers who follow it.
 * A primary body's notification behaviour stays with the city admin, as do the
 * name, the type, the tier and the Diavgeia scopes.
 */
export async function editAdministrativeBodyContacts(
    id: string,
    contacts: AdministrativeBodyContactsEdit,
    documentSendSettings?: DocumentSendSettingInput[],
): Promise<AdministrativeBodyWithSettings> {
    const existingBody = await prisma.administrativeBody.findUnique({
        where: { id },
        select: { cityId: true, tier: true },
    });
    if (!existingBody) throw new NotFoundError('Administrative body not found');

    await withUserAuthorizedToEdit({ cityId: existingBody.cityId, administrativeBodyId: id });
    await withSuperadminForDocumentFields(documentSendSettings);
    if (contacts.notificationBehavior !== undefined && !isSecondaryBody(existingBody)) {
        throw new BadRequestError('The notification behaviour of this body is set by the city admin');
    }
    const updatedBody = await prisma.$transaction(async (tx) => {
        const updated = await tx.administrativeBody.update({
            where: { id },
            data: definedFields(contacts, ADMINISTRATIVE_BODY_CONTACT_KEYS),
        });
        if (documentSendSettings) await replaceDocumentSendSettings(tx, id, documentSendSettings);
        return updated;
    });
    return withParsedConventions(updatedBody);
}

/**
 * Deletes a body that holds no meetings and no roles. The schema sets the
 * body of its meetings to null and deletes its roles, and the visibility
 * rules read a meeting with no body and a person with no role as primary.
 * Deleting a secondary body that is not empty would therefore show its
 * meetings and its members (for example the minors of a youth council) in
 * every default list. Deleting only the roles of the members has the same
 * effect, so the message asks for the people.
 *
 * The admin of the city may; the admin of the body alone may not. The city
 * comes from the URL, so a body of another city is not found there.
 */
export async function deleteAdministrativeBody(id: string, cityId: string): Promise<void> {
    const existingBody = await prisma.administrativeBody.findUnique({
        where: { id },
        select: { cityId: true, _count: { select: { meetings: true, roles: true } } },
    });
    if (!existingBody || existingBody.cityId !== cityId) throw new NotFoundError('Administrative body not found');
    await withUserAuthorizedToEdit({ cityId });
    const { meetings, roles } = existingBody._count;
    if (meetings > 0 || roles > 0) {
        throw new ConflictError(
            `The body still has ${meetings} meeting(s) and ${roles} member role(s). Delete its meetings and its members (the people) first. For a member who holds another role, delete only the role on this body.`
        );
    }

    try {
        await prisma.administrativeBody.delete({
            where: { id },
        });
    } catch (error) {
        console.error('Error deleting administrative body:', error);
        throw new Error('Failed to delete administrative body');
    }
}

/**
 * A body on the directory of its type (#829): its public fields, its city,
 * and what a card draws: the active members, the released meetings, the
 * last of them. `now` is the instant a membership counts as active at.
 */
function bodyDirectorySelect(now: Date) {
    return {
        ...publicAdministrativeBodySelect,
        city: {
            select: { id: true, name: true, name_en: true, name_municipality: true, name_municipality_en: true, logoImage: true, timezone: true },
        },
        _count: { select: { meetings: { where: { released: true } } } },
        // The holders of the active roles: one person can hold two roles on a body.
        roles: { where: { OR: getActiveRoleCondition(now) }, select: { personId: true } },
        // The last meeting held: a published next meeting is not it.
        meetings: { where: { released: true, dateTime: { lte: now } }, orderBy: { dateTime: 'desc' }, take: 1, select: { id: true, dateTime: true } },
    } satisfies Prisma.AdministrativeBodySelect;
}

/**
 * The bodies of one type on the directory of a realm (#829): the bodies that
 * released a meeting, in the public cities of the realm. A city is public by
 * status or through a secondary body, as PUBLIC_CITY_WHERE reads it.
 */
function bodyDirectoryWhere(realm: Realm, type: DirectoryBodyType): Prisma.AdministrativeBodyWhereInput {
    return { type, meetings: { some: { released: true } }, city: { realm, ...PUBLIC_CITY_WHERE } };
}

/**
 * The bodies of one type across a realm that have released a meeting, in
 * public cities, by city and then by name: the directory of the type (#829).
 * `memberCount` counts the people with an active role on the body.
 */
export async function getBodyDirectory(realm: Realm, type: DirectoryBodyType) {
    const bodies = await prisma.administrativeBody.findMany({
        where: bodyDirectoryWhere(realm, type),
        select: bodyDirectorySelect(new Date()),
        orderBy: [{ city: { name: 'asc' } }, { name: 'asc' }],
    });
    return bodies.map(({ roles, ...body }) => ({ ...body, memberCount: new Set(roles.map(role => role.personId)).size }));
}

export type BodyDirectoryRow = Awaited<ReturnType<typeof getBodyDirectory>>[number];

/** How many bodies the directory of a type lists in a realm: the sitemap advertises a directory that has one. */
export async function countBodyDirectory(realm: Realm, type: DirectoryBodyType): Promise<number> {
    return prisma.administrativeBody.count({ where: bodyDirectoryWhere(realm, type) });
}
