"use server";
import { Person, Prisma } from '@prisma/client';
import type { PersonRoleOutput } from '@/lib/zod-schemas/person';
import prisma from "./prisma";
import { withUserAuthorizedToEdit, getRoleLimitForCity, personIsOwnedByBodyAdmin } from "@/lib/auth";
import { NotFoundError } from "@/lib/api/errors";
import { activeGrantWhere } from "@/lib/auth/grants.server";
import { getActiveRoleCondition, hasCityLevelRole, getRoleTypePriority } from "../utils";
import { validateRolesForBodyAdmin } from "@/lib/utils/roles";
import { rolesWithBodyType, withPersonImageAuthorized, withPersonImageKept } from "@/lib/db/personImage";
import { isSecondaryBody, personTierWhere, type BodyScope } from "@/lib/utils/bodyTier";
import { RoleWithRelations, peopleOnly, roleWithRelationsInclude } from "./types";

export type PersonWithRelations = Person & {
    roles: RoleWithRelations[];
};

/** What the people admin page shows of a voiceprint. */
const voicePrintSummarySelect = {
    id: true, sourceAudioUrl: true, startTimestamp: true, endTimestamp: true, createdAt: true,
} satisfies Prisma.VoicePrintSelect;
export type VoicePrintSummary = Prisma.VoicePrintGetPayload<{ select: typeof voicePrintSummarySelect }>;

// Voiceprints are biometric data. Only expose them through
// getPeopleWithVoicePrintsForCity, which checks authorization.
export type PersonWithVoicePrints = PersonWithRelations & {
    voicePrints: VoicePrintSummary[];
    /** `administrators` counts the accounts that manage the person. */
    _count: { administrators: number };
};

/**
 * Delete a person, with the roles, the attendance, the votes and the
 * voiceprints on them. The cascade deletes the voiceprint rows, not the clips
 * in the bucket: the caller runs deleteVoiceDataWithoutConsent after this, as
 * the person API route does.
 *
 * The admin of the city may; the admin of the person or of a body alone may
 * not. The city comes from the URL, so a person of another city is not found
 * there.
 */
export async function deletePerson(id: string, cityId: string): Promise<void> {
    const person = await prisma.person.findUnique({ where: { id }, select: { cityId: true } });
    if (!person || person.cityId !== cityId) throw new NotFoundError('Person not found');
    await withUserAuthorizedToEdit({ cityId });
    try {
        await prisma.person.delete({
            where: { id },
        });
    } catch (error) {
        console.error('Error deleting person:', error);
        throw new Error('Failed to delete person');
    }
}

/** The columns of a role that the person form sends. */
function roleFields(role: PersonRoleOutput) {
    return {
        cityId: role.cityId,
        partyId: role.partyId,
        administrativeBodyId: role.administrativeBodyId,
        name: role.name,
        name_en: role.name_en,
        isHead: role.isHead,
        startDate: role.startDate,
        endDate: role.endDate,
        electedOrder: role.electedOrder,
    };
}

export async function createPerson(data: {
    cityId: string;
    name: string;
    name_en: string;
    name_short: string;
    name_short_en: string;
    image: string | null;
    profileUrl: string | null;
    roles: PersonRoleOutput[];
}): Promise<Person> {
    await withRolesAuthorized(data.cityId, data.roles);
    if (data.image) await withPersonImageAuthorized(await rolesWithBodyType(data.roles), null);
    try {
        const newPerson = await prisma.person.create({
            data: {
                cityId: data.cityId,
                name: data.name,
                name_en: data.name_en,
                name_short: data.name_short,
                name_short_en: data.name_short_en,
                image: data.image,
                profileUrl: data.profileUrl,
                roles: {
                    create: data.roles.map(roleFields)
                }
            },
            include: {
                roles: roleWithRelationsInclude
            }
        });
        return newPerson;
    } catch (error) {
        console.error('Error creating person:', error);
        throw new Error('Failed to create person');
    }
}

/**
 * The gate on a person's roles. A city admin or a superadmin gives any role.
 * A body admin gives roles on their bodies only, and at least one, with no
 * party and no other city on any of them: the rules of the people routes
 * (validateRolesForBodyAdmin), applied here too, so a direct call of these
 * functions cannot pass what the routes refuse. On an update, the person must
 * also be theirs: every current role on a body they hold. Without that, an
 * account with a body row and a person row could replace the roles of a
 * councillor through the person row. Anyone else, a person who claimed their
 * own page among them, changes no roles.
 */
async function withRolesAuthorized(
    cityId: string,
    roles: PersonRoleOutput[],
    currentRoles?: { administrativeBodyId: string | null }[],
): Promise<void> {
    const limit = await getRoleLimitForCity(cityId);
    if (!limit) return;
    const refused = validateRolesForBodyAdmin(roles, limit)
        ?? (roles.some(role => role.cityId && role.cityId !== cityId) ? { error: 'Every role must be in this city.' } : null)
        ?? (currentRoles && !personIsOwnedByBodyAdmin(currentRoles, limit) ? { error: 'This person has a role outside the bodies you administer.' } : null);
    if (refused) throw new Error(`Not authorized: ${refused.error}`);
}

export async function editPerson(id: string, data: {
    name: string;
    name_en: string;
    name_short: string;
    name_short_en: string;
    image?: string | null;
    profileUrl: string | null;
    /** Replaces every role of the person. Absent, the roles stay as they are. */
    roles?: PersonRoleOutput[];
}): Promise<Person> {
    await withUserAuthorizedToEdit({ personId: id });
    if (data.roles) {
        const person = await prisma.person.findUnique({
            where: { id },
            select: { cityId: true, roles: { select: { administrativeBodyId: true } } },
        });
        if (!person) throw new Error('Person not found');
        await withRolesAuthorized(person.cityId, data.roles, person.roles);
    }
    await withPersonImageKept(id, data);
    const roles = data.roles;
    try {
        const updatedPerson = await prisma.$transaction(async (tx) => {
            // First, because it locks the row of the person. A second save waits here,
            // so its delete sees the roles that the first one created.
            await tx.person.update({
                where: { id },
                data: {
                    name: data.name,
                    name_en: data.name_en,
                    name_short: data.name_short,
                    name_short_en: data.name_short_en,
                    ...(data.image !== undefined && { image: data.image }),
                    profileUrl: data.profileUrl,
                },
            });

            // The roles are replaced as a set: delete them all, then create the new ones.
            if (roles) {
                await tx.role.deleteMany({
                    where: { personId: id }
                });
                await tx.role.createMany({
                    data: roles.map(role => ({ personId: id, ...roleFields(role) }))
                });
            }

            return await tx.person.findUniqueOrThrow({
                where: { id },
                include: {
                    roles: roleWithRelationsInclude
                }
            });
        });
        return updatedPerson;
    } catch (error) {
        console.error('Error editing person:', error);
        throw new Error('Failed to edit person');
    }
}

export async function getPerson(id: string): Promise<PersonWithRelations | null> {
    try {
        const person = await prisma.person.findUnique({
            where: { id },
            include: {
                roles: roleWithRelationsInclude
            }
        });
        return person;
    } catch (error) {
        console.error('Error fetching person:', error);
        throw new Error('Failed to fetch person');
    }
}

/**
 * The people of a city, as a reader lists them (#829): the people and parties
 * tabs, the council band, the people API, MCP `list_people`, the people OG
 * image and the search filters. An absent scope is the primary tier, the roster that the identity
 * band counts; `tier` widens it (see personTierWhere). Content that names a
 * person, such as a meeting of a secondary body, reads getPeopleOfCityForContent.
 */
export async function listPeopleOfCity(
    cityId: string,
    options: { scope?: Pick<BodyScope, 'tier'>; activeRolesOnly?: boolean } = {},
): Promise<PersonWithRelations[]> {
    return findPeopleOfCity({ cityId, ...personTierWhere(options.scope?.tier) }, options.activeRolesOnly ?? false);
}

/** How many people listPeopleOfCity lists for the same scope. */
export async function countPeopleOfCity(cityId: string, scope: Pick<BodyScope, 'tier'> = {}): Promise<number> {
    return prisma.person.count({ where: { cityId, ...personTierWhere(scope.tier) } });
}

/**
 * Every person of a city, in every tier: the lookup of anyone who may appear
 * in content (the meeting page and its speakers, the minutes, the export, the
 * speaker candidates of the tasks). A youth council's meeting names its
 * members, so this lookup must keep them. A list for readers reads
 * listPeopleOfCity.
 */
export async function getPeopleOfCityForContent(cityId: string, activeRolesOnly: boolean = false): Promise<PersonWithRelations[]> {
    return findPeopleOfCity({ cityId }, activeRolesOnly);
}

async function findPeopleOfCity(where: Prisma.PersonWhereInput, activeRolesOnly: boolean): Promise<PersonWithRelations[]> {
    try {
        const now = new Date();
        const people = await prisma.person.findMany({
            where,
            include: {
                roles: {
                    where: activeRolesOnly ? {
                        OR: getActiveRoleCondition(now)
                    } : undefined,
                    ...roleWithRelationsInclude
                }
            }
        });
        return people.sort(() => Math.random() - 0.5);
    } catch (error) {
        console.error('Error fetching people for city:', error);
        throw new Error('Failed to fetch people for city');
    }
}

/**
 * Everyone who holds, or held, a role on the body, with all their roles. The
 * page of the body splits them into members and former members by the dates
 * of the role on that body.
 */
export async function getPeopleOfBody(cityId: string, administrativeBodyId: string): Promise<PersonWithRelations[]> {
    return prisma.person.findMany({
        where: { cityId, roles: { some: { administrativeBodyId } } },
        include: { roles: roleWithRelationsInclude },
    });
}

export async function getPeopleWithVoicePrintsForCity(cityId: string): Promise<PersonWithVoicePrints[]> {
    await withUserAuthorizedToEdit({ cityId });
    try {
        const people = await prisma.person.findMany({
            where: { cityId },
            include: {
                roles: roleWithRelationsInclude,
                voicePrints: {
                    select: voicePrintSummarySelect,
                    orderBy: {
                        createdAt: 'desc'
                    },
                    take: 1 // Only get the most recent voiceprint
                },
                _count: { select: { administrators: { where: { ...activeGrantWhere, user: peopleOnly } } } }
            }
        });
        return people;
    } catch (error) {
        console.error('Error fetching people with voiceprints for city:', error);
        throw new Error('Failed to fetch people with voiceprints for city');
    }
}

/**
 * Whether a person may speak at a meeting of the given administrative body.
 * One rule for every kind of body:
 * - the members of the body that is meeting;
 * - the municipal council;
 * - the holders of a city-level role (mayor, deputy mayors, general secretary);
 * - the heads of the communities;
 * - people with no administrative body.
 *
 * Officials and councillors from outside the body attend and speak, at a
 * committee as much as at the council. The rest of the city does not: most of
 * it is ordinary members of community councils.
 *
 * Only city-level roles are read on the meeting date. Membership counts
 * whenever it was held: people go on speaking after the role's recorded end,
 * and on 53 reviewed meetings a date check would have dropped about one person
 * from a list and left out two who spoke.
 */
function maySpeakAtMeeting(person: PersonWithRelations, administrativeBodyId: string, date: Date): boolean {
    if (hasCityLevelRole(person.roles, date)) {
        return true;
    }
    const isInCouncil = person.roles.some(role => role.administrativeBody?.type === 'council');
    const isCommunityHead = person.roles.some(role => role.administrativeBody?.type === 'community' && role.isHead);
    const hasNoAdminBody = !person.roles.some(role => role.administrativeBody);

    return isMemberOf(person, administrativeBodyId) || isInCouncil || isCommunityHead || hasNoAdminBody;
}

/** Whether a person has held a role on a body, whenever that was (see maySpeakAtMeeting on dates). */
function isMemberOf(person: PersonWithRelations, administrativeBodyId: string): boolean {
    return person.roles.some(role => role.administrativeBodyId === administrativeBodyId);
}

/**
 * The people who may speak at a meeting (see maySpeakAtMeeting): whose
 * voiceprints transcribe matches against, and who the transcript tasks are told
 * about. A meeting with no administrative body gets all people in the city. A
 * meeting of a secondary body gets that body's members and nobody else: the
 * municipality's roster does not sit there.
 *
 * `date` is the meeting date: city-level roles are read on it.
 */
export async function getPeopleWhoMaySpeak(cityId: string, administrativeBodyId: string | null, date: Date): Promise<PersonWithRelations[]> {
    const allPeople = await getPeopleOfCityForContent(cityId);
    if (!administrativeBodyId) {
        return allPeople;
    }
    const body = await prisma.administrativeBody.findUnique({ where: { id: administrativeBodyId }, select: { tier: true } });
    if (isSecondaryBody(body)) {
        return allPeople.filter(person => isMemberOf(person, administrativeBodyId));
    }
    return allPeople.filter(person => maySpeakAtMeeting(person, administrativeBodyId, date));
}

/**
 * Get relevant people for a meeting based on its administrative body type.
 * This filters people to avoid AI confusion by only including relevant members.
 * It serves the tasks that read documents (the agenda, the decisions). The tasks
 * that hear the meeting use getPeopleWhoMaySpeak.
 *
 * Rules:
 * - Council meetings (type=council): everyone who may speak there (see maySpeakAtMeeting)
 * - Every other body, primary or secondary: only the members of that body
 * - No admin body: All people in the city
 *
 * `date` is the meeting date: city-level roles are read on it, as in getPeopleWhoMaySpeak.
 */
export async function getPeopleForMeeting(cityId: string, administrativeBodyId: string | null, date: Date): Promise<PersonWithRelations[]> {
    const allPeople = await getPeopleOfCityForContent(cityId);

    // If no administrative body, return all people
    if (!administrativeBodyId) {
        return allPeople;
    }

    // Get the administrative body to check its type
    const adminBody = await prisma.administrativeBody.findUnique({
        where: { id: administrativeBodyId }
    });

    if (!adminBody) {
        // If admin body not found, return all people as fallback
        console.warn(`Administrative body ${administrativeBodyId} not found, returning all people`);
        return allPeople;
    }

    // Filter based on administrative body type
    if (adminBody.type === 'council') {
        // Council meetings: Include council members, people with no admin body, community heads, and mayors
        // Sort by role priority so the most important members come first
        const filtered = allPeople.filter(person => maySpeakAtMeeting(person, administrativeBodyId, date));

        return filtered.sort((a, b) => {
            const bestRoleA = Math.min(...a.roles.map(getRoleTypePriority));
            const bestRoleB = Math.min(...b.roles.map(getRoleTypePriority));
            return bestRoleA - bestRoleB;
        });
    }

    // A committee, a κοινότητα, a youth council: only the members of that body.
    return allPeople.filter(person => isMemberOf(person, administrativeBodyId));
}
