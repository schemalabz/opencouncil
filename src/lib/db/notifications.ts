import "server-only";

import { NotificationPreference, Petition, City, Topic, User, Location, Prisma, Realm } from '@prisma/client';
import * as z from 'zod';
import { auth } from "@/auth";
import { getCurrentUser, hasRight, withRight } from "@/lib/auth";
import { classifyDeliveries, deliveriesWhereForStatus } from '@/lib/notifications/deliveryStatus';
import { attachGeometryToCities } from "./cities";
import { getNotificationRegionOf, getNotificationRegionsOf, type NotificationRegion } from "./cityRegion";
import { getDiscussionSecondsForSubjects } from "./subject";
import prisma from "@/lib/db/prisma";
import { Result, createSuccess, createError } from "@/lib/result";
import { PHONE_IN_USE_CODE, PHONE_REJECTION_CODES, normalizeMobilePhone } from "@/lib/utils/phone";
import { phoneBelongsToAnotherUser, setAccountPhone } from "./phoneVerification";
import { ConflictError, NotFoundError, notAuthorizedError } from "@/lib/api/errors";
import { publicAdministrativeBodyRelation, publicAdministrativeBodySelect } from "./types/administrativeBody";
import { roleWithRelationsInclude } from "./types/roles";
import { peopleOnly } from "./types/user";
import { sendPetitionReceivedAdminAlert, sendUserOnboardedAdminAlert, sendNotificationSignupAdminAlert } from "@/lib/discord";
import { matchUsersToSubjects } from "@/lib/notifications/matching";
import { generateEmailContent } from "@/lib/notifications/content";
import { sendWelcomeEmail } from "@/lib/notifications/welcome";
import { setNotisSubscription } from "@/lib/notis/client";
import { sortSubjectsByDiscussion, type SortableSubject } from "@/lib/utils";
import { pageSlice, paginationOf, type Pagination } from "@/lib/zod-schemas/listQuery";
import type { SubjectImportance } from "@/lib/zod-schemas/notification";
import { saveNotificationPreferencesSchema, savePetitionSchema } from "@/lib/zod-schemas/onboarding";
import { sendMagicLink } from "@/lib/auth/magicLink";
import { isMachineAccountAddress } from "@/lib/auth/machineAccounts";
import { meetingDisplayName, meetingLabel } from '@/lib/meetingName';
import { ALL_SCOPE, isSecondaryBody, meetingAudienceWhere } from '@/lib/utils/bodyTier';
import { getRoleLabelAt } from '@/lib/utils/roles';
import { emailLocaleForRealm } from '@/lib/email/emailLocale';
import type { NotificationEmailSubject } from '@/lib/email/templates/NotificationEmail';
import { getRoleTitles } from '@/i18n/roleTitles';

/**
 * The order of a notification's subjects in the email and on its page: the
 * longest discussion first. The seconds are those of getDiscussionSecondsForSubjects,
 * the measure that the cards of the page show and that Notis orders by. Before
 * the meeting no subject has discussion time, so the order is importance and then
 * agenda position.
 */
function longestDiscussionFirst<T extends { subject: SortableSubject & { id: string } }>(
    rows: T[],
    discussionSeconds: Map<string, number>
): T[] {
    return sortSubjectsByDiscussion(
        rows.map(row => ({ ...row.subject, row })),
        subject => discussionSeconds.get(subject.id) ?? 0
    ).map(({ row }) => row);
}

// Type definitions for user preferences data
export type PetitionWithRelations = Petition & {
    city: City;
};

export type NotificationPreferenceWithRelations = NotificationPreference & {
    city: City;
    locations: Location[];
    interests: Topic[];
};

export type UserPreference = {
    cityId: string;
    city: City & { geometry?: any };
    isPetition: boolean;
    petitionData?: {
        name: string;
        isResident: boolean;
        isCitizen: boolean;
        otherRelation: string | null;
        phone?: string;
    };
    locations?: {
        id: string;
        text: string;
        coordinates: [number, number];
    }[];
    topics?: Topic[];
    // The email summary, on notification preferences only; the phone channel is the person's.
    notifyByEmail?: boolean;
};

/**
 * Get server session wrapper
 */
async function getServerSession() {
    return await auth();
}

/**
 * Ownership guard for the userId-parameterised functions below.
 * A browser-facing action or route can supply an arbitrary userId.
 * Require the current session to own that id, or be a superadmin.
 * Do not use this guard for the token-authorised unsubscribe path.
 */
async function requireSelfOrSuperadmin(userId: string): Promise<void> {
    const actor = await getCurrentUser();
    if (!actor || (actor.id !== userId && !actor.isSuperAdmin)) {
        throw notAuthorizedError(Boolean(actor));
    }
}

// The bodies the reader follows (#829): the meeting page promises an update
// only where one will come.
export const cityPreferenceInclude = {
    interests: true,
    locations: true,
    bodies: { select: { id: true } },
} satisfies Prisma.NotificationPreferenceInclude;

export type CityNotificationPreference = Prisma.NotificationPreferenceGetPayload<{ include: typeof cityPreferenceInclude }>;

/**
 * Get a user's notification preference for a specific city, if it exists.
 * Returns the preference with topics and locations, or null.
 */
export async function getNotificationPreferenceForCity(userId: string, cityId: string): Promise<CityNotificationPreference | null> {
    await requireSelfOrSuperadmin(userId);
    return prisma.notificationPreference.findUnique({
        where: { userId_cityId: { userId, cityId } },
        include: cityPreferenceInclude,
    });
}

/**
 * The point of each location, by id. A location whose geometry is missing or
 * not a point is absent from the map; `withCoordinates` gives it the (0,0)
 * sentinel the rest of the app reads as "no coordinates".
 */
export async function getLocationCoordinates(locationIds: string[]): Promise<Record<string, [number, number]>> {
    if (locationIds.length === 0) return {};
    const rows = await prisma.$queryRaw<{ id: string; geometry: string | null }[]>`
        SELECT l."id" AS id, ST_AsGeoJSON(l.coordinates)::text AS geometry
        FROM "Location" l
        WHERE l.id IN (${Prisma.join(locationIds)})
    `;
    const coordinates: Record<string, [number, number]> = {};
    for (const row of rows) {
        if (!row.geometry) continue;
        const parsed = JSON.parse(row.geometry);
        if (parsed.type === 'Point' && Array.isArray(parsed.coordinates) && parsed.coordinates.length === 2) {
            coordinates[row.id] = parsed.coordinates as [number, number];
        }
    }
    return coordinates;
}

export function withCoordinates<L extends { id: string; text: string }>(
    locations: L[],
    coordinates: Record<string, [number, number]>,
): { id: string; text: string; coordinates: [number, number] }[] {
    return locations.map(loc => ({ id: loc.id, text: loc.text, coordinates: coordinates[loc.id] ?? [0, 0] }));
}

/**
 * Get all user preferences (notifications and petitions)
 */
export async function getUserPreferences(): Promise<UserPreference[]> {
    const session = await getServerSession();

    if (!session?.user?.email) {
        throw new Error("User not authenticated");
    }

    try {
        // Find the user
        const user = await prisma.user.findUnique({
            where: { email: session.user.email },
        });

        if (!user) {
            throw new Error("User not found");
        }

        // Get user's notification preferences
        const notificationPreferences = await prisma.notificationPreference.findMany({
            where: { userId: user.id },
            include: {
                city: true,
                locations: true,
                interests: true,
            }
        });

        // Get user's petitions
        const petitions = await prisma.petition.findMany({
            where: { userId: user.id },
            include: {
                city: true,
            }
        });

        // Combine results
        const cities = [...notificationPreferences.map(np => np.city), ...petitions.map(p => p.city)];
        const citiesWithGeometry = await attachGeometryToCities(cities);

        const coordinates = await getLocationCoordinates(
            notificationPreferences.flatMap(np => np.locations.map(loc => loc.id))
        );

        const preferences: UserPreference[] = [];

        // Add notification preferences
        for (const np of notificationPreferences) {
            const cityWithGeometry = citiesWithGeometry.find(c => c.id === np.cityId);

            if (cityWithGeometry) {
                const processedLocations = withCoordinates(np.locations, coordinates);

                preferences.push({
                    cityId: np.cityId,
                    city: cityWithGeometry,
                    isPetition: false,
                    locations: processedLocations,
                    topics: np.interests,
                    notifyByEmail: np.notifyByEmail,
                });
            }
        }

        // Add petitions
        for (const petition of petitions) {
            const cityWithGeometry = citiesWithGeometry.find(c => c.id === petition.cityId);

            if (cityWithGeometry) {
                // For the petition model, we need to create a name from userId if it doesn't exist
                // The prisma model doesn't have a name field
                const petitionName = user.name || `User-${user.id.slice(0, 8)}`;

                preferences.push({
                    cityId: petition.cityId,
                    city: cityWithGeometry,
                    isPetition: true,
                    petitionData: {
                        name: petitionName,
                        isResident: petition.is_resident,
                        isCitizen: petition.is_citizen,
                        otherRelation: petition.other_relation,
                    }
                });
            }
        }

        return preferences;

    } catch (error) {
        console.error('Error fetching user preferences:', error);
        throw error;
    }
}

/**
 * What a signed-in signup save sets on the account: the onboarded flag, for
 * a user who has a name and lacks the flag. The signup asked for what the
 * profile's onboarding asks, so a user that Google created (onboarded false,
 * name from Google) is onboarded by the save, and the onboarding form does
 * not greet them on their next visit to the profile. One rule for both the
 * notifications and the petition save.
 */
function signupOnboards(user: Pick<User, 'name' | 'onboarded'>): boolean {
    return Boolean(user.name) && !user.onboarded;
}

/**
 * Delete the given Location rows that nothing points at any more.
 *
 * A preference's places are its own rows: saveNotificationPreferences creates
 * fresh ones on every save. Once a preference lets go of one, by a save that
 * drops it or by its own deletion, the reader's address must be gone, not
 * just unlinked. A row that a subject or another preference still uses stays.
 */
async function deleteUnusedLocations(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await tx.location.deleteMany({
        where: { id: { in: ids }, subjects: { none: {} }, notificationPreferences: { none: {} } },
    });
}

/**
 * A preference for the region of the municipality `cityId`, with copies of
 * the places `locationIds` and with the topics `topicIds`, but with no body:
 * the bodies that a reader follows belong to the municipality (#994).
 *
 * The caller names no region. This reads the region of the municipality and
 * checks again that readers can follow it. It returns the region when it
 * created the preference. It returns null, and writes nothing, when the
 * municipality has no such region and when the reader has a preference for
 * the region already: that preference stays as the reader set it.
 */
async function addRegionPreference(
    tx: Prisma.TransactionClient,
    input: { userId: string; cityId: string; locationIds: string[]; topicIds: string[]; notifyByEmail?: boolean },
): Promise<NotificationRegion | null> {
    const region = await getNotificationRegionOf(input.cityId, tx);
    if (!region) return null;
    const existing = await tx.notificationPreference.findUnique({
        where: { userId_cityId: { userId: input.userId, cityId: region.id } },
        select: { id: true },
    });
    if (existing) return null;

    // Each preference owns its places (deleteUnusedLocations), so the region
    // gets copies, not the rows of the municipality.
    const copies = input.locationIds.length > 0
        ? await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO "Location" ("id", "text", "type", "coordinates")
            SELECT gen_random_uuid(), "text", "type", "coordinates"
            FROM "Location" WHERE "id" IN (${Prisma.join(input.locationIds)})
            RETURNING id
        `
        : [];
    await tx.notificationPreference.create({
        data: {
            userId: input.userId,
            cityId: region.id,
            ...(input.notifyByEmail !== undefined ? { notifyByEmail: input.notifyByEmail } : {}),
            ...(copies.length > 0 ? { locations: { connect: copies.map(({ id }) => ({ id })) } } : {}),
            ...(input.topicIds.length > 0 ? { interests: { connect: input.topicIds.map(id => ({ id })) } } : {}),
        },
    });
    return region;
}

/** The alert and the welcome email of a preference that a reader added for a region alone. */
function announceRegionPreference(userId: string, region: NotificationRegion, counts: { locationCount: number; topicCount: number }) {
    sendNotificationSignupAdminAlert({ cityId: region.id, cityName: region.name_en, ...counts });
    sendWelcomeEmail(userId, region).catch(err =>
        console.error('Error sending welcome email:', err)
    );
}

/**
 * Subscribe the reader of the preference `preferenceId` to the region of its
 * municipality too, with the same places and topics (#994). The profile
 * offers it to a reader who subscribed before the signup asked. It returns
 * the region, or null when there is nothing to add (addRegionPreference).
 */
export async function followRegionOfPreference(preferenceId: string, userId: string): Promise<NotificationRegion | null> {
    await requireSelfOrSuperadmin(userId);
    const added = await prisma.$transaction(async (tx) => {
        // Locked, as a save and a delete lock it: two requests for one
        // preference run one after the other, so the second finds the region
        // preference of the first.
        const [locked] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "NotificationPreference" WHERE id = ${preferenceId} AND "userId" = ${userId} FOR UPDATE
        `;
        if (!locked) throw new NotFoundError('Notification preference not found');
        const source = await tx.notificationPreference.findUniqueOrThrow({
            where: { id: locked.id },
            select: {
                cityId: true,
                notifyByEmail: true,
                locations: { select: { id: true } },
                interests: { select: { id: true } },
            },
        });
        const region = await addRegionPreference(tx, {
            userId,
            cityId: source.cityId,
            locationIds: source.locations.map(({ id }) => id),
            topicIds: source.interests.map(({ id }) => id),
            notifyByEmail: source.notifyByEmail,
        });
        return region && { region, locationCount: source.locations.length, topicCount: source.interests.length };
    });
    if (!added) return null;
    announceRegionPreference(userId, added.region, added);
    return added.region;
}

/**
 * Create or update notification preferences
 */
export async function saveNotificationPreferences(
    input: z.input<typeof saveNotificationPreferencesSchema>
): Promise<Result<NotificationPreference>> {
    const validation = saveNotificationPreferencesSchema.safeParse(input);
    // The machine domain is reserved: a signup must never create a person there.
    if (!validation.success || isMachineAccountAddress(validation.data.email)) {
        return createError('Invalid input');
    }
    // notifyByPhone/notifyByEmail: the channel consent of the delivery step.
    // A flag that the caller leaves out is not written (the signup leaves out
    // notifyByPhone when the phone channel is locked). The phone channel is the
    // person's (User.notifyByPhone), the email summary is this municipality's.
    const {
        cityId, locations, topicIds, phone: rawPhone, email, name,
        notifyByPhone, notifyByEmail, bodyIds, returnTo, alsoRegion,
    } = validation.data;
    // A phone is stored as a mobile number in E.164 or not at all (@/lib/phone):
    // the old input let national numbers through, and they reached nobody.
    let phone: string | undefined;
    if (rawPhone) {
        const parsed = normalizeMobilePhone(rawPhone);
        if (!parsed.ok) return createError(PHONE_REJECTION_CODES[parsed.reason]);
        phone = parsed.e164;
    }
    const session = await getServerSession();

    let userId: string;
    let isNewlyCreatedUser = false;
    // The signed-in user this save onboards, for the admin alert.
    let onboardedUserId: string | null = null;

    console.log('Saving notification preferences for cityId:', cityId);

    try {
        // Get or create user
        if (session?.user?.email) {
            // Authenticated user
            const user = await prisma.user.findUnique({
                where: { email: session.user.email }
            });

            if (!user) {
                throw new Error("User not found");
            }

            userId = user.id;

            // WhatsApp consent needs a number to reach: the one given now, or
            // the one already on the account.
            if (notifyByPhone && !phone && !user.phone) {
                return createError(PHONE_REJECTION_CODES.empty);
            }

            // Update phone if provided, with the onboarding flag in the same
            // write. Any other holder refuses it here, as before: only the
            // profile offers the code that takes a number over.
            const onboards = signupOnboards(user);
            const flags = onboards ? { onboarded: true } : {};
            if (phone) {
                if (!(await setAccountPhone(user.id, phone, flags)).ok) {
                    return createError(PHONE_IN_USE_CODE);
                }
            } else if (onboards) {
                await prisma.user.update({ where: { id: user.id }, data: flags });
            }
            if (onboards) onboardedUserId = user.id;
        } else if (email) {
            if (notifyByPhone && !phone) {
                return createError(PHONE_REJECTION_CODES.empty);
            }
            // Non-authenticated user
            // Check if this email already exists
            let user = await prisma.user.findUnique({
                where: { email }
            });

            if (user) {
                // A reader who already has an account, signed out. Sending
                // them away to type the same email into the sign-in page
                // loses the form: the link goes out from here instead, and
                // the draft their browser kept puts the form back when they
                // return. A send that fails falls back to the sign-in link
                // in the alert, so the message never promises an email that
                // was not sent.
                const sent = await sendMagicLink(email, returnTo);
                return createError(sent ? "email_exists_link_sent" : "email_exists");
            } else {
                if (phone && (await phoneBelongsToAnotherUser(phone))) {
                    return createError(PHONE_IN_USE_CODE);
                }
                // Create new user
                const newUser = await prisma.user.create({
                    data: {
                        email,
                        name: name || '',
                        phone,
                        allowProductUpdates: true,
                        onboarded: true,
                    }
                });

                userId = newUser.id;
                isNewlyCreatedUser = true;

                await sendMagicLink(email);
            }
        } else {
            throw new Error("Either authenticated session or email must be provided");
        }

        // Verify the topics exist before connecting them. Topics are a global,
        // pre-existing taxonomy looked up by id; locations, by contrast, are
        // created below from their raw data.
        let validTopicIds: string[] = [];
        if (topicIds && topicIds.length > 0) {
            const topics = await prisma.topic.findMany({
                where: { id: { in: topicIds } },
                select: { id: true }
            });
            validTopicIds = topics.map(topic => topic.id);
        }

        // The bodies a reader may follow: secondary bodies of this city. Any
        // other id is dropped, as an unknown topic is.
        const validBodyIds = bodyIds?.length
            ? (await prisma.administrativeBody.findMany({
                  where: { id: { in: bodyIds }, cityId, tier: 'secondary' },
                  select: { id: true },
              })).map(body => body.id)
            : [];

        // Create the locations and the preference in one transaction. The
        // locations are created here (server-side, at submit time) rather than
        // by a separate client action, and they commit only together with the
        // preference — so an abandoned or failing submit (e.g. the email_exists
        // return above) never leaves orphaned Location rows behind.
        const { preference, wasNew, region } = await prisma.$transaction(async (tx) => {
            const locationIds: string[] = [];
            for (const loc of locations) {
                const rows = await tx.$queryRaw<{ id: string }[]>`
                    INSERT INTO "Location" ("id", "text", "type", "coordinates")
                    VALUES (
                        gen_random_uuid(),
                        ${loc.text},
                        'point'::"LocationType",
                        ST_SetSRID(ST_MakePoint(${loc.coordinates[0]}, ${loc.coordinates[1]}), 4326)
                    )
                    RETURNING id
                `;
                if (rows[0]) locationIds.push(rows[0].id);
            }

            const locationConnect = locationIds.length > 0
                ? { connect: locationIds.map(id => ({ id })) }
                : undefined;
            const interestConnect = validTopicIds.length > 0
                ? { connect: validTopicIds.map(id => ({ id })) }
                : undefined;
            // The whole list, so an unticked body leaves; nothing when the
            // caller did not ask about the bodies at all.
            const bodiesWrite = bodyIds === undefined ? {} : { bodies: { set: validBodyIds.map(id => ({ id })) } };

            // Only the channels the caller decided on are written: a flag that
            // the caller leaves out stays as it is, and a new row takes the
            // schema default.
            const channels = notifyByEmail !== undefined ? { notifyByEmail } : {};
            if (notifyByPhone !== undefined) {
                await tx.user.update({ where: { id: userId }, data: { notifyByPhone } });
            }

            // The reader ticked the offer of the region (#994): a second
            // preference, in the same transaction, from the places and the
            // topics of this save.
            const regionPreference = () => alsoRegion
                ? addRegionPreference(tx, { userId, cityId, locationIds, topicIds: validTopicIds, notifyByEmail })
                : null;

            // Locked, as deleteNotificationPreference locks it: a save and a delete of
            // the same preference run one after the other, so neither leaves the
            // other's places behind.
            const [locked] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM "NotificationPreference" WHERE "userId" = ${userId} AND "cityId" = ${cityId} FOR UPDATE
            `;
            const existing = locked
                ? await tx.notificationPreference.findUnique({
                      where: { id: locked.id },
                      select: { id: true, locations: { select: { id: true } } },
                  })
                : null;

            if (existing) {
                // Replace the connections wholesale: clear, then reconnect.
                await tx.notificationPreference.update({
                    where: { id: existing.id },
                    data: { locations: { set: [] }, interests: { set: [] } },
                });
                const updated = await tx.notificationPreference.update({
                    where: { id: existing.id },
                    data: { locations: locationConnect, interests: interestConnect, ...bodiesWrite, ...channels },
                    include: { city: true, locations: true, interests: true },
                });
                // The places this save replaced, removed ones included.
                await deleteUnusedLocations(tx, existing.locations.map((location) => location.id));
                return { preference: updated, wasNew: false, region: await regionPreference() };
            }

            const created = await tx.notificationPreference.create({
                data: {
                    userId, cityId, locations: locationConnect, interests: interestConnect, ...channels,
                    ...(validBodyIds.length > 0 ? { bodies: { connect: validBodyIds.map(id => ({ id })) } } : {}),
                },
                include: { city: true, locations: true, interests: true },
            });
            return { preference: created, wasNew: true, region: await regionPreference() };
        });

        // Alerts and welcome messages fire only for a brand-new preference, and
        // only after the transaction commits.
        if (wasNew) {
            sendNotificationSignupAdminAlert({
                cityId,
                cityName: preference.city.name_en,
                locationCount: preference.locations.length,
                topicCount: preference.interests.length,
            });

            // The welcome email, non-blocking. The WhatsApp welcome is Notis's:
            // its poller enrolls the reader and opens the thread with the intro.
            // One email names the municipality and the region.
            sendWelcomeEmail(userId, preference.city, region).catch(err =>
                console.error('Error sending welcome email:', err)
            );
        }
        const counts = { locationCount: preference.locations.length, topicCount: preference.interests.length };
        if (region && wasNew) {
            sendNotificationSignupAdminAlert({ cityId: region.id, cityName: region.name_en, ...counts });
        } else if (region) {
            // A reader who edits a saved preference and ticks the offer.
            announceRegionPreference(userId, region, counts);
        }

        // A user this save created, or a signed-in user it onboarded.
        if (isNewlyCreatedUser || onboardedUserId) {
            sendUserOnboardedAdminAlert({
                cityId,
                cityName: preference.city.name_en,
                onboardingSource: 'notification_preferences',
                ...(onboardedUserId ? { signedInUserId: onboardedUserId } : {}),
            });
        }

        return createSuccess(preference);
    } catch (error) {
        console.error('Error saving notification preferences:', error);
        return createError('An unexpected error occurred.');
    }
}

/**
 * Create or update petition
 */
export async function savePetition(
    input: z.input<typeof savePetitionSchema>
): Promise<Result<Petition>> {
    const validation = savePetitionSchema.safeParse(input);
    if (!validation.success || isMachineAccountAddress(validation.data.email)) {
        return createError('Invalid input');
    }
    const { cityId, isResident, isCitizen, otherRelation, phone: rawPhone, email, name, returnTo } = validation.data;
    // otherRelation: null clears it, undefined keeps it.
    const relation = {
        is_resident: isResident,
        is_citizen: isCitizen,
        ...(otherRelation !== undefined ? { other_relation: otherRelation || null } : {}),
    };
    // Same rule as saveNotificationPreferences: a mobile in E.164 or nothing.
    let phone: string | undefined;
    if (rawPhone) {
        const parsed = normalizeMobilePhone(rawPhone);
        if (!parsed.ok) return createError(PHONE_REJECTION_CODES[parsed.reason]);
        phone = parsed.e164;
    }
    const session = await getServerSession();

    let userId: string;
    let isNewlyCreatedUser = false;
    // The signed-in user this save onboards, for the admin alert.
    let onboardedUserId: string | null = null;

    try {
        // Get or create user
        if (session?.user?.email) {
            // Authenticated user
            const user = await prisma.user.findUnique({
                where: { email: session.user.email }
            });

            if (!user) {
                throw new Error("User not found");
            }

            userId = user.id;

            // Always set allowPetitionUpdates (submitting a petition is implicit
            // consent for petition updates); merge phone in if provided. One
            // write for the number, the consent and the onboarding flag: a
            // failure leaves none of them.
            const onboards = signupOnboards(user);
            const flags = { allowPetitionUpdates: true, ...(onboards ? { onboarded: true } : {}) };
            if (phone) {
                const saved = await setAccountPhone(user.id, phone, flags);
                if (!saved.ok) return createError(PHONE_IN_USE_CODE);
            } else {
                await prisma.user.update({ where: { id: user.id }, data: flags });
            }
            if (onboards) onboardedUserId = user.id;
        } else if (email) {
            // Non-authenticated user
            // Check if this email already exists
            let user = await prisma.user.findUnique({
                where: { email }
            });

            if (user) {
                // A reader who already has an account, signed out. Sending
                // them away to type the same email into the sign-in page
                // loses the form: the link goes out from here instead, and
                // the draft their browser kept puts the form back when they
                // return. A send that fails falls back to the sign-in link
                // in the alert, so the message never promises an email that
                // was not sent.
                const sent = await sendMagicLink(email, returnTo);
                return createError(sent ? "email_exists_link_sent" : "email_exists");
            } else {
                if (phone && (await phoneBelongsToAnotherUser(phone))) {
                    return createError(PHONE_IN_USE_CODE);
                }
                // Create new user
                const newUser = await prisma.user.create({
                    data: {
                        email,
                        name: name || '',
                        phone,
                        allowProductUpdates: true,
                        allowPetitionUpdates: true,
                        onboarded: true,
                    }
                });

                userId = newUser.id;
                isNewlyCreatedUser = true;

                await sendMagicLink(email);
            }
        } else {
            throw new Error("Either authenticated session or email must be provided");
        }

        // Check if petition already exists
        const existingPetition = await prisma.petition.findUnique({
            where: {
                userId_cityId: {
                    userId,
                    cityId
                }
            }
        });

        if (existingPetition) {
            // Update existing petition
            const result = await prisma.petition.update({
                where: { id: existingPetition.id },
                data: relation,
                include: {
                    city: true
                }
            });
            return createSuccess(result);
        } else {
            // Create new petition
            const result = await prisma.petition.create({
                data: {
                    userId,
                    cityId,
                    ...relation,
                },
                include: {
                    city: true
                }
            });

            // Send Discord admin alert for new petition
            sendPetitionReceivedAdminAlert({
                cityId,
                cityName: result.city.name_en,
                isResident: isResident,
                isCitizen: isCitizen,
            });

            // A user this save created, or a signed-in user it onboarded.
            if (isNewlyCreatedUser || onboardedUserId) {
                sendUserOnboardedAdminAlert({
                    cityId,
                    cityName: result.city.name_en,
                    onboardingSource: 'petition',
                    ...(onboardedUserId ? { signedInUserId: onboardedUserId } : {}),
                });
            }

            return createSuccess(result);
        }
    } catch (error) {
        console.error('Error saving petition:', error);
        return createError('An unexpected error occurred.');
    }
}

/**
 * Calculate if any user locations are within specified distance of subject location
 */
export async function calculateProximityMatches(
    userLocationIds: string[],
    subjectLocationId: string,
    distanceMeters: number
): Promise<boolean> {
    if (!userLocationIds.length || !subjectLocationId) {
        return false;
    }

    try {
        const result = await prisma.$queryRaw<Array<{ count: bigint }>>`
            SELECT COUNT(*) as count
            FROM "Location" ul
            CROSS JOIN "Location" sl
            WHERE ul.id = ANY(${userLocationIds})
            AND sl.id = ${subjectLocationId}
            AND sl.type = 'point'
            AND ST_DWithin(
                ul.coordinates::geography,
                sl.coordinates::geography,
                ${distanceMeters}
            )
        `;

        return result[0] && Number(result[0].count) > 0;
    } catch (error) {
        console.error('Error calculating proximity matches:', error);
        return false;
    }
}

/**
 * A meeting with what the automatic notifications need: the facts the news
 * rule reads, the body's behavior, and the names of the Discord alerts.
 */
export const meetingForNotificationsInclude = {
    administrativeBody: { select: { ...publicAdministrativeBodySelect, notificationBehavior: true } },
    city: true,
} satisfies Prisma.CouncilMeetingInclude;

export type MeetingForNotifications = Prisma.CouncilMeetingGetPayload<{ include: typeof meetingForNotificationsInclude }>;

// Caller-gated, like createNotificationsForMeeting.
export async function getMeetingForNotifications(cityId: string, meetingId: string): Promise<MeetingForNotifications> {
    return prisma.councilMeeting.findUniqueOrThrow({
        where: { cityId_id: { cityId, id: meetingId } },
        include: meetingForNotificationsInclude,
    });
}

/**
 * The readers of a city that a meeting's subjects match, by subject importance
 * and their preferences. createNotificationsForMeeting notifies them; the
 * release preview (countEmailRecipientsForMeeting) and the impact preview of a
 * manual send (previewNotificationImpact) count them. The audience is
 * meetingAudienceWhere (src/lib/utils/bodyTier.ts).
 */
async function matchMeetingRecipients(
    cityId: string,
    meetingId: string,
    subjectImportanceOverrides?: Record<string, SubjectImportance>
) {
    // Fetch meeting with subjects and administrative body
    const meeting = await prisma.councilMeeting.findUnique({
        where: { cityId_id: { cityId, id: meetingId } },
        include: {
            subjects: {
                include: {
                    topic: true,
                    location: true
                }
            },
            city: true,
            administrativeBody: publicAdministrativeBodyRelation
        }
    });

    if (!meeting) {
        throw new NotFoundError(`Meeting ${meetingId} not found`);
    }

    const notificationPreferences = await prisma.notificationPreference.findMany({
        where: { ...meetingAudienceWhere(cityId, meeting.administrativeBody), user: peopleOnly },
        include: {
            user: true,
            locations: true,
            interests: true
        }
    });

    if (notificationPreferences.length === 0) {
        return { meeting, recipients: [] };
    }

    // Transform notification preferences to the format expected by matching function
    // Group by userId to ensure we only have one entry per user (even though unique constraint should prevent duplicates)
    const usersWithPreferencesMap = new Map<string, {
        userId: string;
        locations: { id: string }[];
        interests: { id: string }[];
    }>();
    const userPrefMap = new Map<string, typeof notificationPreferences[0]>();

    for (const pref of notificationPreferences) {
        if (!usersWithPreferencesMap.has(pref.userId)) {
            usersWithPreferencesMap.set(pref.userId, {
                userId: pref.userId,
                locations: pref.locations.map(loc => ({ id: loc.id })),
                interests: pref.interests.map(interest => ({ id: interest.id }))
            });
            userPrefMap.set(pref.userId, pref);
        } else {
            // If user already exists, merge locations and interests (shouldn't happen due to unique constraint, but be safe)
            const existing = usersWithPreferencesMap.get(pref.userId)!;
            const locationIds = new Set([...existing.locations.map(l => l.id), ...pref.locations.map(l => l.id)]);
            const interestIds = new Set([...existing.interests.map(i => i.id), ...pref.interests.map(i => i.id)]);
            usersWithPreferencesMap.set(pref.userId, {
                userId: pref.userId,
                locations: Array.from(locationIds).map(id => ({ id })),
                interests: Array.from(interestIds).map(id => ({ id }))
            });
            // Keep the first preference for user data access
        }
    }

    const usersWithPreferences = Array.from(usersWithPreferencesMap.values());

    // Transform subjects to the format expected by matching function
    const subjectsForMatching = meeting.subjects.map(subject => ({
        id: subject.id,
        topicId: subject.topicId,
        locationId: subject.locationId
    }));

    // Build effective importance overrides:
    // - If overrides are provided (manual creation), use them
    // - Otherwise, use the subject's stored importance values
    const effectiveOverrides: Record<string, SubjectImportance> = subjectImportanceOverrides || {};

    if (!subjectImportanceOverrides) {
        for (const subject of meeting.subjects) {
            effectiveOverrides[subject.id] = {
                topicImportance: (subject.topicImportance as SubjectImportance['topicImportance']) || 'normal',
                proximityImportance: (subject.proximityImportance as SubjectImportance['proximityImportance']) || 'none'
            };
        }
    }

    // Use shared matching logic to determine which users should be notified.
    // The audience of a secondary body's meeting is its followers (see
    // meetingAudienceWhere), and the follow is the match.
    const userSubjectMatches = await matchUsersToSubjects(
        subjectsForMatching,
        usersWithPreferences,
        effectiveOverrides,
        { followedBody: isSecondaryBody(meeting.administrativeBody) },
    );

    // Filter out users with no matching subjects
    const recipients = Array.from(userSubjectMatches.entries())
        .filter(([_, subjects]) => subjects.size > 0)
        .map(([userId, matches]) => ({ preference: userPrefMap.get(userId)!, matches }));

    return { meeting, recipients };
}

/**
 * How many readers createNotificationsForMeeting would email, with the
 * subjects' stored importance. A reader who already has a notification of this
 * type is skipped there, so it is not counted here.
 */
// Caller-gated, like createNotificationsForMeeting: the release preview authorizes first.
export async function countEmailRecipientsForMeeting(
    cityId: string,
    meetingId: string,
    type: 'beforeMeeting' | 'afterMeeting'
): Promise<number> {
    const { recipients } = await matchMeetingRecipients(cityId, meetingId);
    const notified = new Set((await prisma.notification.findMany({
        where: { cityId, meetingId, type },
        select: { userId: true },
    })).map(({ userId }) => userId));
    return recipients.filter(({ preference }) => preference.notifyByEmail && !notified.has(preference.userId)).length;
}

const subjectIntroducerSelect = {
    id: true,
    introducedBy: { select: { name: true, roles: roleWithRelationsInclude } },
} satisfies Prisma.SubjectSelect;

/**
 * Who introduces each subject of a meeting, for the email: the name, and the
 * role held on the day of the meeting. A subject without an introducer is not
 * in the map.
 */
async function getIntroducersForEmail(
    meeting: { id: string; cityId: string; dateTime: Date; city: City }
): Promise<Map<string, NonNullable<NotificationEmailSubject['introducedBy']>>> {
    const [subjects, roleTitles] = await Promise.all([
        prisma.subject.findMany({
            where: { cityId: meeting.cityId, councilMeetingId: meeting.id, personId: { not: null } },
            select: subjectIntroducerSelect,
        }),
        getRoleTitles(meeting.city, emailLocaleForRealm(meeting.city.realm)),
    ]);
    return new Map(subjects.flatMap(({ id, introducedBy }) => introducedBy
        ? [[id, { name: introducedBy.name, role: getRoleLabelAt(introducedBy.roles, roleTitles, meeting.dateTime) }]]
        : []));
}

/**
 * Core notification creation function
 * Creates notifications for a meeting based on subject importance and user preferences
 */
// Caller-gated: invoked by the processAgenda/summarize tasks (no user session)
// and by the per-city notifications route. Because a task caller has no
// session, this cannot take an inner auth gate; its user-facing callers
// authorize first. This module intentionally has no `"use server"` directive,
// so this function is not a Server Action.
export async function createNotificationsForMeeting(
    cityId: string,
    meetingId: string,
    type: 'beforeMeeting' | 'afterMeeting',
    subjectImportanceOverrides?: Record<string, SubjectImportance>
): Promise<{ notificationsCreated: number; subjectsTotal: number; notificationIds: string[] }> {
    try {
        console.log(`Creating ${type} notifications for meeting ${meetingId} in city ${cityId}`);

        const { meeting, recipients } = await matchMeetingRecipients(cityId, meetingId, subjectImportanceOverrides);

        if (recipients.length === 0) {
            console.log('No users matched any subjects');
            return { notificationsCreated: 0, subjectsTotal: 0, notificationIds: [] };
        }

        console.log(`Creating notifications for ${recipients.length} users`);

        // Read once for the meeting: every recipient's email uses the same order
        // and the same introducers.
        const [discussionSeconds, introducers] = await Promise.all([
            getDiscussionSecondsForSubjects(meeting.subjects.map(subject => subject.id)),
            getIntroducersForEmail(meeting),
        ]);

        // Create notifications and deliveries
        const notificationIds: string[] = [];
        let totalSubjects = 0;

        for (const { preference: userPref, matches: subjectMatches } of recipients) {
            const { userId, user } = userPref;

            if (!userPref.notifyByEmail && !user.notifyByPhone) {
                continue;
            }

            try {
                // Create the notification
                const notification = await prisma.notification.create({
                    data: {
                        userId,
                        cityId,
                        meetingId,
                        type,
                        subjects: {
                            create: Array.from(subjectMatches).map(match => ({
                                subjectId: match.subjectId,
                                reason: match.reason
                            }))
                        }
                    },
                    include: {
                        subjects: {
                            include: {
                                subject: {
                                    include: {
                                        topic: true,
                                        location: true
                                    }
                                }
                            }
                        }
                    }
                });

                notificationIds.push(notification.id);
                totalSubjects += notification.subjects.length;

                // Generate email and SMS content
                const notificationData = {
                    id: notification.id,
                    userId,
                    cityId,
                    type,
                    subjects: longestDiscussionFirst(notification.subjects, discussionSeconds).map(ns => ({
                        id: ns.subject.id,
                        name: ns.subject.name,
                        description: ns.subject.description,
                        introducedBy: introducers.get(ns.subject.id) ?? null,
                        topic: ns.subject.topic ? {
                            name: ns.subject.topic.name,
                            colorHex: ns.subject.topic.colorHex
                        } : null
                    })),
                    meeting: {
                        dateTime: meeting.dateTime,
                        administrativeBody: meeting.administrativeBody
                    },
                    city: {
                        name_municipality: meeting.city.name_municipality,
                        realm: meeting.city.realm
                    }
                };

                // Create email delivery if user wants to be notified by email
                if (userPref.notifyByEmail) {
                    const emailContent = await generateEmailContent(notificationData);
                    await prisma.notificationDelivery.create({
                        data: {
                            notificationId: notification.id,
                            medium: 'email',
                            status: 'pending',
                            email: user.email,
                            title: emailContent.title,
                            body: emailContent.body
                        }
                    });
                }

                // No message delivery: WhatsApp and SMS are Notis's for every
                // reader (services/notis enrolls anyone with phone delivery on
                // and writes its own messages). A phone-only reader keeps the
                // in-app notification with zero deliveries, which the admin
                // views read as "skipped".
            } catch (error: any) {
                // Handle unique constraint error - notification already exists
                if (error?.code === 'P2002' && error?.meta?.target?.includes('userId') && error?.meta?.target?.includes('cityId') && error?.meta?.target?.includes('meetingId') && error?.meta?.target?.includes('type')) {
                    console.log(`Notification already exists for user ${userId}, city ${cityId}, meeting ${meetingId}, type ${type} - skipping`);
                    continue;
                }
                // Re-throw other errors
                throw error;
            }
        }

        console.log(`Created ${notificationIds.length} notifications with ${totalSubjects} total subject matches`);

        return {
            notificationsCreated: notificationIds.length,
            subjectsTotal: totalSubjects,
            notificationIds
        };

    } catch (error) {
        console.error('Error creating notifications for meeting:', error);
        throw error;
    }
}

/**
 * Update delivery status after send attempt
 */
// Caller-gated: driven by the delivery sender (deliver.ts), which runs from the
// admin/city "release notifications" routes. No cityId is available here to
// scope on; the routes authorize. Tracked follow-up to move off the action surface.
// `messageSentVia` is not written here: this app sends no WhatsApp or SMS
// message. The column keeps the channel of the messages it sent before Notis,
// which the notification page and the admin row still show.
export async function updateDeliveryStatus(
    deliveryId: string,
    status: 'sent' | 'failed' | 'skipped'
) {
    await prisma.notificationDelivery.update({
        where: { id: deliveryId },
        data: {
            status,
            sentAt: status === 'sent' ? new Date() : undefined
        }
    });
}

/** The cities of the notifications, each once. An unknown id names none. */
export async function getNotificationCityIds(notificationIds: string[]): Promise<string[]> {
    const rows = await prisma.notification.findMany({
        where: { id: { in: notificationIds } },
        select: { cityId: true },
        distinct: ['cityId'],
    });
    return rows.map((row) => row.cityId);
}

/**
 * Get pending deliveries for notifications
 */
export async function getPendingDeliveries(notificationIds: string[]) {
    return await prisma.notificationDelivery.findMany({
        where: {
            notificationId: { in: notificationIds },
            status: 'pending'
        },
        include: {
            notification: {
                include: {
                    user: true,
                    city: true,
                    meeting: {
                        include: {
                            administrativeBody: publicAdministrativeBodyRelation
                        }
                    },
                    subjects: {
                        include: {
                            subject: {
                                include: {
                                    topic: true
                                }
                            }
                        }
                    }
                }
            }
        }
    });
}

// Types for meeting-grouped notification stats
export type NotificationStatusCounts = {
    sent: number;
    pending: number;
    failed: number;
    // Every delivery deliberately withheld (e.g. the Notis rollout skipping
    // the message medium) — distinct from sent so rollout observability is
    // honest.
    skipped: number;
    total: number;
};

export type MeetingNotificationStats = {
    meetingId: string;
    meetingName: string;
    /** The name with the body and the date, for a reader that has only the name (an aria-label). */
    meetingLabel: string;
    meetingDate: Date;
    cityId: string;
    cityName: string;
    administrativeBodyName: string | null;
    before: NotificationStatusCounts | null;
    after: NotificationStatusCounts | null;
};

export type MeetingNotificationsGrouped = {
    meetings: MeetingNotificationStats[];
    pagination: Pagination;
};

/**
 * Get notifications grouped by meeting for admin dashboard
 * Returns paginated meetings with notification stats (before/after with status counts)
 */
export async function getNotificationsGroupedByMeeting(filters: {
    cityId?: string;
    status?: 'pending' | 'sent' | 'failed' | 'skipped';
    type?: 'beforeMeeting' | 'afterMeeting';
    startDate?: Date;
    endDate?: Date;
    page?: number;
    pageSize?: number;
}, realms: Realm[] | null): Promise<MeetingNotificationsGrouped> {
    // The admin notifications route is the guard: it calls getAdminRealms
    // first and passes the realms (null: every realm). This module is server-only.
    const {
        cityId,
        status,
        type,
        startDate,
        endDate,
        page = 1,
        pageSize = 20
    } = filters;

    // Build the where clause for notifications
    const notificationWhere: Prisma.NotificationWhereInput = realms ? { city: { realm: { in: realms } } } : {};

    if (startDate || endDate) {
        const dateFilter: { gte?: Date; lte?: Date } = {};
        if (startDate) dateFilter.gte = startDate;
        if (endDate) dateFilter.lte = endDate;
        notificationWhere.meeting = { dateTime: dateFilter };
    }

    if (cityId) {
        notificationWhere.cityId = cityId;
    }

    if (type) {
        notificationWhere.type = type;
    }

    // The status filter must select exactly the notifications the stats below
    // classify with that status — one shared rule builds both halves (see
    // src/lib/notifications/deliveryStatus.ts).
    if (status) {
        Object.assign(notificationWhere, deliveriesWhereForStatus(status));
    }

    // First, get all distinct meeting IDs that have notifications matching our filters
    const notificationsWithMeetings = await prisma.notification.findMany({
        where: notificationWhere,
        select: {
            meetingId: true,
            cityId: true,
            meeting: {
                select: {
                    dateTime: true
                }
            }
        },
        distinct: ['meetingId', 'cityId']
    });

    // Get unique meeting keys and sort by date descending
    const meetingKeys = notificationsWithMeetings
        .map(n => ({ meetingId: n.meetingId, cityId: n.cityId, dateTime: n.meeting.dateTime }))
        .sort((a, b) => new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime());

    const pagination = paginationOf(meetingKeys.length, page, pageSize);
    const paginatedMeetingKeys = pageSlice(meetingKeys, page, pageSize);

    if (paginatedMeetingKeys.length === 0) {
        return { meetings: [], pagination };
    }

    // Fetch full notification data for the paginated meetings
    const notifications = await prisma.notification.findMany({
        where: {
            OR: paginatedMeetingKeys.map(mk => ({
                meetingId: mk.meetingId,
                cityId: mk.cityId
            }))
        },
        include: {
            city: {
                select: {
                    id: true,
                    name: true,
                    name_municipality: true,
                    timezone: true
                }
            },
            meeting: {
                select: {
                    id: true,
                    name: true,
                    name_en: true,
                    kind: true,
                    sessionNumber: true,
                    urgent: true,
                    dateTime: true,
                    administrativeBody: {
                        select: {
                            name: true,
                            name_en: true
                        }
                    }
                }
            },
            deliveries: {
                select: {
                    status: true
                }
            }
        }
    });

    // Group notifications by meeting and calculate stats
    const meetingStatsMap = new Map<string, MeetingNotificationStats>();

    for (const notification of notifications) {
        const key = `${notification.cityId}-${notification.meetingId}`;

        if (!meetingStatsMap.has(key)) {
            meetingStatsMap.set(key, {
                meetingId: notification.meetingId,
                // The row shows the body and the date in their own lines.
                meetingName: meetingDisplayName(notification.meeting, 'el', notification.city.timezone),
                meetingLabel: meetingLabel(notification.meeting, 'el', notification.city.timezone),
                meetingDate: notification.meeting.dateTime,
                cityId: notification.cityId,
                cityName: notification.city.name_municipality || notification.city.name,
                administrativeBodyName: notification.meeting.administrativeBody?.name || null,
                before: null,
                after: null
            });
        }

        const stats = meetingStatsMap.get(key)!;

        // One shared rule with the status filter above — see
        // src/lib/notifications/deliveryStatus.ts.
        const notificationStatus = classifyDeliveries(notification.deliveries.map(d => d.status));

        // Update the appropriate type stats
        const typeKey = notification.type === 'beforeMeeting' ? 'before' : 'after';

        if (!stats[typeKey]) {
            stats[typeKey] = { sent: 0, pending: 0, failed: 0, skipped: 0, total: 0 };
        }

        stats[typeKey]![notificationStatus]++;
        stats[typeKey]!.total++;
    }

    // Convert map to array and sort by meeting date descending
    const meetings = Array.from(meetingStatsMap.values())
        .sort((a, b) => new Date(b.meetingDate).getTime() - new Date(a.meetingDate).getTime());

    return { meetings, pagination };
}

/**
 * The notifications of a meeting: for the expanded row of the admin page, and
 * for the delivery counts of the send dialog. Only a city admin gets the
 * readers (the user and the email and phone of each delivery). A sender
 * without `admin` gets the delivery states alone, which the counts need.
 */
export async function getNotificationsForMeeting(
    meetingId: string,
    cityId: string,
    type?: 'beforeMeeting' | 'afterMeeting'
) {
    await withRight('notification.send', { cityId, councilMeetingId: meetingId });
    const whereClause: Prisma.NotificationWhereInput = {
        meetingId,
        cityId
    };

    if (type) {
        whereClause.type = type;
    }

    const notifications = await prisma.notification.findMany({
        where: whereClause,
        include: {
            user: {
                select: {
                    id: true,
                    email: true,
                    name: true
                }
            },
            deliveries: {
                select: {
                    id: true,
                    medium: true,
                    status: true,
                    email: true,
                    phone: true,
                    messageSentVia: true,
                    sentAt: true,
                    createdAt: true
                }
            },
            subjects: {
                select: {
                    reason: true,
                    subject: {
                        select: {
                            id: true,
                            name: true
                        }
                    }
                }
            }
        },
        orderBy: {
            createdAt: 'desc'
        }
    });
    if (await hasRight('admin', { cityId })) return notifications;
    return notifications.map(({ user: _user, userId: _userId, deliveries, ...notification }) => ({
        ...notification,
        user: null,
        userId: null,
        deliveries: deliveries.map(({ email: _email, phone: _phone, ...delivery }) => ({ ...delivery, email: null, phone: null })),
    }));
}

/**
 * Delete all notifications for specified meetings (bulk delete)
 * Optionally filter by notification type (beforeMeeting/afterMeeting)
 */
export async function deleteNotificationsForMeetings(
    meetingKeys: Array<{ meetingId: string; cityId: string }>,
    type?: 'beforeMeeting' | 'afterMeeting'
): Promise<number> {
    // The keys may span cities: the viewer must administer each of them.
    for (const cityId of new Set(meetingKeys.map(mk => mk.cityId))) {
        await withRight('admin', { cityId });
    }
    const result = await prisma.notification.deleteMany({
        where: {
            OR: meetingKeys.map(mk => ({
                meetingId: mk.meetingId,
                cityId: mk.cityId,
                ...(type && { type })
            }))
        }
    });

    return result.count;
}

/**
 * Get all cities that have notifications (for filter dropdown)
 */
export async function getCitiesWithNotifications(realms: Realm[] | null): Promise<Array<{ id: string; name: string }>> {
    // The admin notifications route is the guard (see getNotificationsGroupedByMeeting).
    const cities = await prisma.notification.findMany({
        where: realms ? { city: { realm: { in: realms } } } : {},
        select: {
            city: {
                select: {
                    id: true,
                    name: true,
                    name_municipality: true
                }
            }
        },
        distinct: ['cityId']
    });

    return cities.map(n => ({
        id: n.city.id,
        name: n.city.name_municipality || n.city.name
    }));
}

/**
 * Get all notification preferences for a user
 */
export async function getUserNotificationPreferences(userId: string) {
    await requireSelfOrSuperadmin(userId);
    try {
        const preferences = await prisma.notificationPreference.findMany({
            where: { userId },
            include: {
                city: {
                    select: {
                        id: true,
                        name: true,
                        name_municipality: true
                    }
                },
                locations: {
                    select: {
                        id: true,
                        text: true
                    }
                },
                interests: {
                    select: {
                        id: true,
                        name: true,
                        colorHex: true
                    }
                },
                bodies: {
                    select: {
                        id: true,
                        name: true,
                        name_en: true
                    }
                }
            },
            orderBy: {
                createdAt: 'desc'
            }
        });
        // The region of a municipality that the reader does not follow yet
        // (#994): the profile offers it beside the municipality.
        const followed = new Set(preferences.map(preference => preference.cityId));
        const regions = await getNotificationRegionsOf([...followed]);
        return preferences.map(preference => {
            const region = regions.get(preference.cityId);
            return { ...preference, regionOffer: region && !followed.has(region.id) ? region : null };
        });
    } catch (error) {
        console.error('Error fetching user notification preferences:', error);
        throw new Error('Failed to fetch notification preferences');
    }
}

/**
 * Update the email summary of one preference. The phone channel is the
 * person's, not the preference's (setNotifyByPhoneForUser).
 */
export async function updateNotificationPreferenceChannels(
    preferenceId: string,
    userId: string,
    channels: { notifyByEmail?: boolean }
) {
    await requireSelfOrSuperadmin(userId);
    const preference = await prisma.notificationPreference.findUnique({
        where: { id: preferenceId }
    });

    if (!preference || preference.userId !== userId) {
        throw new NotFoundError('Notification preference not found');
    }

    return prisma.notificationPreference.update({
        where: { id: preferenceId },
        data: channels,
    });
}

/**
 * The reader's phone channel as this database knows it: their consent (the
 * poller's enrollment gate and the fan-out audience filter) and the number
 * it would reach. The subscription itself is Notis's;
 * src/lib/actions/notis.ts joins the two.
 */
export async function getPhoneChannelState(userId: string): Promise<{ notifyByPhone: boolean; phone: string | null }> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true, notifyByPhone: true } });
    return { notifyByPhone: user?.notifyByPhone ?? false, phone: user?.phone ?? null };
}

/** The profile's single Νότης switch and the signup's card write the same fact. */
export async function setNotifyByPhoneForUser(userId: string, enabled: boolean): Promise<void> {
    await prisma.user.update({ where: { id: userId }, data: { notifyByPhone: enabled } });
}

/**
 * Delete a notification preference
 */
export async function deleteNotificationPreference(preferenceId: string, userId: string) {
    await requireSelfOrSuperadmin(userId);
    try {
        // Delete the preference, and with it the reader's places. The row is
        // locked before its places are read, as saveNotificationPreferences locks
        // it, so a save in another tab cannot add places this delete misses.
        await prisma.$transaction(async (tx) => {
            const [locked] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM "NotificationPreference" WHERE id = ${preferenceId} FOR UPDATE
            `;
            const preference = locked
                ? await tx.notificationPreference.findUnique({
                      where: { id: preferenceId },
                      include: { locations: { select: { id: true } } },
                  })
                : null;

            // Verify this preference belongs to the user
            if (!preference || preference.userId !== userId) {
                throw new NotFoundError('Notification preference not found');
            }

            await tx.notificationPreference.delete({ where: { id: preferenceId } });
            await deleteUnusedLocations(tx, preference.locations.map((location) => location.id));
        });

        return { success: true };
    } catch (error) {
        console.error('Error deleting notification preference:', error);
        throw error;
    }
}

/**
 * Fetch the data the unsubscribe page needs to render for a (userId, cityId)
 * pair extracted from an unsubscribe token. Returns null if the user no
 * longer exists.
 */
export async function getUnsubscribeContext(userId: string, cityId?: string): Promise<{
    cityName: string | null;
    userEmail: string;
    allowProductUpdates: boolean;
    allowPetitionUpdates: boolean;
    citySubscribed: boolean;
} | null> {
    const [city, user, cityPreference] = await Promise.all([
        cityId
            ? prisma.city.findUnique({
                where: { id: cityId },
                select: { name_municipality: true },
            })
            : Promise.resolve(null),
        prisma.user.findUnique({
            where: { id: userId },
            select: { email: true, allowProductUpdates: true, allowPetitionUpdates: true, notifyByPhone: true },
        }),
        cityId
            ? prisma.notificationPreference.findUnique({
                where: { userId_cityId: { userId, cityId } },
                select: { notifyByEmail: true },
            })
            : Promise.resolve(null),
    ]);

    if (!user) return null;

    return {
        cityName: city?.name_municipality ?? null,
        userEmail: user.email,
        allowProductUpdates: user.allowProductUpdates,
        allowPetitionUpdates: user.allowPetitionUpdates,
        citySubscribed: Boolean(cityPreference && (cityPreference.notifyByEmail || user.notifyByPhone)),
    };
}

// The three unsubscribe functions below take a userId but are authorized by a
// signed unsubscribe token at the route/page (no session), so they cannot use
// requireSelfOrSuperadmin. They only clear subscription state or read the
// unsubscribe context. This module intentionally has no `"use server"`
// directive, so clients cannot call them directly and bypass the token check.
export async function disableAllNotificationPreferences(userId: string) {
    await Promise.all([
        prisma.notificationPreference.updateMany({
            where: { userId },
            data: { notifyByEmail: false },
        }),
        prisma.user.updateMany({
            where: { id: userId },
            data: { notifyByPhone: false },
        }),
    ]);
    // "All" includes Νότης. Best effort: the flag already mutes the proactive
    // audience, and the reader can still say ΣΤΟΠ to him.
    await setNotisSubscription(userId, 'unsubscribed');
}

/**
 * Set the user-level email subscription flags. Authorized by the unsubscribe
 * token at the calling route — see the note above disableAllNotificationPreferences.
 * The email-unsubscribe flow uses this instead of updateUserProfile, which
 * requires a session.
 */
export async function setUserEmailSubscriptionFlags(
    userId: string,
    flags: { allowProductUpdates?: boolean; allowPetitionUpdates?: boolean },
): Promise<void> {
    // updateMany (not update) so a stale unsubscribe link for a since-deleted
    // user is a no-op rather than a P2025 500 — matching disableAll/disableByCity.
    await prisma.user.updateMany({
        where: { id: userId },
        data: flags,
    });
}

export async function disableNotificationPreferenceByCityId(userId: string, cityId: string) {
    // No-op when no row matches: a user clicking the unsubscribe link a second
    // time (or whose city preference was already removed) shouldn't see an error.
    await prisma.notificationPreference.updateMany({
        where: { userId, cityId },
        data: { notifyByEmail: false },
    });
}


/**
 * Get notifications for a user in a specific city
 */
export async function getUserNotifications(userId: string, cityId?: string, limit: number = 50) {
    await requireSelfOrSuperadmin(userId);
    try {
        const notifications = await prisma.notification.findMany({
            where: {
                userId,
                ...(cityId ? { cityId } : {}),
            },
            include: {
                city: {
                    select: {
                        name: true,
                        name_municipality: true,
                    }
                },
                meeting: {
                    select: {
                        id: true,
                        name: true,
                        dateTime: true
                    }
                },
                subjects: {
                    select: {
                        subject: {
                            select: {
                                name: true
                            }
                        }
                    }
                },
                deliveries: {
                    select: {
                        status: true,
                        medium: true,
                        sentAt: true
                    }
                }
            },
            orderBy: {
                createdAt: 'desc'
            },
            take: limit
        });
        return notifications;
    } catch (error) {
        console.error('Error fetching user notifications:', error);
        throw new Error('Failed to fetch user notifications');
    }
}

/**
 * Get a notification by ID with all related data for public view
 */
export async function getNotificationForView(id: string) {
    try {
        const notification = await prisma.notification.findUnique({
            where: { id },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true
                    }
                },
                city: true,
                meeting: {
                    include: {
                        administrativeBody: publicAdministrativeBodyRelation
                    }
                },
                subjects: {
                    include: {
                        subject: {
                            include: {
                                topic: true,
                                location: true
                            }
                        }
                    },
                    orderBy: {
                        createdAt: 'asc'
                    }
                },
                deliveries: {
                    orderBy: {
                        sentAt: 'desc'
                    }
                }
            }
        });

        if (!notification) {
            return null;
        }

        // Get location coordinates if subjects have locations
        const locationIds = notification.subjects
            .map(ns => ns.subject.locationId)
            .filter((id): id is string => id !== null);

        let locationCoordinates: Record<string, [number, number]> = {};

        if (locationIds.length > 0) {
            const coords = await prisma.$queryRaw<Array<{ id: string; x: number; y: number }>>`
                SELECT id, ST_X(coordinates::geometry) as x, ST_Y(coordinates::geometry) as y
                FROM "Location"
                WHERE id = ANY(${locationIds})
                AND type = 'point'
            `;

            locationCoordinates = coords.reduce((acc, loc) => {
                acc[loc.id] = [loc.x, loc.y];
                return acc;
            }, {} as Record<string, [number, number]>);
        }

        const subjects = longestDiscussionFirst(
            notification.subjects,
            await getDiscussionSecondsForSubjects(notification.subjects.map(ns => ns.subjectId))
        );

        // Fetch statistics for each subject
        const { getStatisticsFor } = await import('@/lib/statistics');
        const subjectStatsPromises = subjects.map(ns =>
            getStatisticsFor({ subjectId: ns.subject.id, scope: ALL_SCOPE }, ['party']).catch(() => null)
        );
        const subjectStats = await Promise.all(subjectStatsPromises);

        // Add coordinates and statistics to the response
        return {
            ...notification,
            subjects: subjects.map((ns, idx) => ({
                ...ns,
                subject: {
                    ...ns.subject,
                    location: ns.subject.location ? {
                        ...ns.subject.location,
                        coordinates: ns.subject.locationId ? locationCoordinates[ns.subject.locationId] : null
                    } : null,
                    statistics: subjectStats[idx]
                }
            }))
        };
    } catch (error) {
        console.error('Error fetching notification:', error);
        return null;
    }
}

/**
 * Delete a notification by ID (admin only)
 * Cascade deletes will handle related NotificationSubject and NotificationDelivery records
 */
export async function deleteNotification(id: string): Promise<void> {
    const notification = await prisma.notification.findUnique({ where: { id }, select: { cityId: true } });
    // An unknown id needs a superadmin, so a bare delete cannot probe any id.
    await withRight('admin', notification ? { cityId: notification.cityId } : {});
    await prisma.notification.delete({
        where: { id }
    });
}

/**
 * The checks of a manual send that come before any matching, shared by the
 * send route and previewNotificationImpact. A missing meeting is a
 * NotFoundError (404). A meeting whose body has its notifications off is a
 * ConflictError (409): the body's setting binds the manual path as
 * notificationOutcome binds the automatic one.
 */
// Caller-gated: both callers check `notification.send` on the meeting first.
export async function requireManualNotificationsAllowed(cityId: string, meetingId: string): Promise<void> {
    const meeting = await prisma.councilMeeting.findUnique({
        where: { cityId_id: { cityId, id: meetingId } },
        select: { administrativeBody: { select: { notificationBehavior: true } } },
    });
    if (!meeting) throw new NotFoundError('Meeting not found');
    if (meeting.administrativeBody?.notificationBehavior === 'NOTIFICATIONS_DISABLED') {
        throw new ConflictError('Notifications are disabled for the administrative body of this meeting');
    }
}

/**
 * The impact preview of a manual send: how many readers the send would notify
 * with these subject importances, in all and per subject.
 *
 * It shares with the send the checks of requireManualNotificationsAllowed,
 * the audience (meetingAudienceWhere) and the matching: both read the
 * recipients of matchMeetingRecipients. It does not share the two filters
 * that the send applies when it writes: the send skips a reader with neither
 * an email nor a phone channel, and a reader who already has a notification
 * of the chosen type. The preview counts those readers.
 */
export async function previewNotificationImpact(
    cityId: string,
    meetingId: string,
    subjectImportances: Record<string, SubjectImportance>,
): Promise<{ totalUsers: number; subjectImpact: Record<string, number> }> {
    await withRight('notification.send', { cityId, councilMeetingId: meetingId });
    await requireManualNotificationsAllowed(cityId, meetingId);
    const { recipients } = await matchMeetingRecipients(cityId, meetingId, subjectImportances);
    const subjectImpact: Record<string, number> = {};
    for (const { matches } of recipients) {
        for (const { subjectId } of matches) subjectImpact[subjectId] = (subjectImpact[subjectId] ?? 0) + 1;
    }
    return { totalUsers: recipients.length, subjectImpact };
}

/**
 * Get map data for notifications (subjects and user preference locations)
 * Returns subject locations and user preference locations with coordinates
 */
export async function getNotificationMapData(meetingId: string, cityId: string): Promise<{
    subjectLocations: Array<{
        id: string;
        name: string;
        locationId: string;
        coordinates: [number, number];
    }>;
    userPreferenceLocations: Array<{
        id: string;
        text: string;
        coordinates: [number, number];
    }>;
}> {
    // The map plots the addresses of readers, so it stays with the city's admins.
    await withRight('admin', { cityId });
    // Get ALL subjects for this meeting (not just matched ones)
    const allSubjects = await prisma.subject.findMany({
        where: {
            cityId,
            councilMeetingId: meetingId,
        },
        include: {
            location: true,
        },
    });

    // Collect subject location IDs from ALL subjects
    const subjectLocationIds = allSubjects
        .filter(s => s.locationId)
        .map(s => s.locationId!);

    // Get all notifications for this meeting to find users for preference locations
    const notifications = await prisma.notification.findMany({
        where: {
            cityId,
            meetingId,
        },
        include: {
            user: {
                select: {
                    id: true,
                },
            },
        },
    });

    // Collect unique user IDs
    const userIds = [...new Set(notifications.map(n => n.userId))];

    // Get user notification preference locations
    const userPreferences = await prisma.notificationPreference.findMany({
        where: {
            userId: { in: userIds },
            cityId,
        },
        include: {
            locations: true,
        },
    });

    const userLocationIds = userPreferences.flatMap(pref =>
        pref.locations.map(loc => loc.id)
    );

    // Fetch all location coordinates
    const allLocationIds = [...new Set([...subjectLocationIds, ...userLocationIds])];

    let locationCoordinates: Record<string, { x: number; y: number }> = {};

    if (allLocationIds.length > 0) {
        const coords = await prisma.$queryRaw<Array<{ id: string; x: number; y: number }>>`
            SELECT id, ST_X(coordinates::geometry) as x, ST_Y(coordinates::geometry) as y
            FROM "Location"
            WHERE id = ANY(${allLocationIds}::text[])
            AND type = 'point'
        `;

        locationCoordinates = coords.reduce((acc, loc) => {
            acc[loc.id] = { x: loc.x, y: loc.y };
            return acc;
        }, {} as Record<string, { x: number; y: number }>);
    }

    // Build subject locations with coordinates from ALL subjects
    const subjectLocations: Array<{
        id: string;
        name: string;
        locationId: string;
        coordinates: [number, number];
    }> = [];

    allSubjects.forEach(subject => {
        if (subject.locationId && locationCoordinates[subject.locationId]) {
            const coords = locationCoordinates[subject.locationId];
            subjectLocations.push({
                id: subject.id,
                name: subject.name,
                locationId: subject.locationId,
                coordinates: [coords.x, coords.y],
            });
        }
    });

    // Build user preference locations with coordinates
    const userPreferenceLocations: Array<{
        id: string;
        text: string;
        coordinates: [number, number];
    }> = [];

    userPreferences.forEach(pref => {
        pref.locations.forEach(loc => {
            if (locationCoordinates[loc.id]) {
                const coords = locationCoordinates[loc.id];
                userPreferenceLocations.push({
                    id: loc.id,
                    text: loc.text,
                    coordinates: [coords.x, coords.y],
                });
            }
        });
    });

    return {
        subjectLocations,
        userPreferenceLocations,
    };
}
