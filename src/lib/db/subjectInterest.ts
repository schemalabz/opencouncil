import 'server-only';

import { Prisma } from '@prisma/client';
import * as z from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { cityPreferenceInclude, type CityNotificationPreference } from '@/lib/db/notifications';
import prisma from '@/lib/db/prisma';
import { missingInterest, subjectInterest } from '@/lib/notifications/subjectInterest';
import { createError, type Result } from '@/lib/result';
import type { Location } from '@/lib/types/onboarding';

const subjectIdSchema = z.string().min(1).max(64);

const subjectInterestSelect = {
    id: true,
    name: true,
    cityId: true,
    councilMeetingId: true,
    topic: { select: { id: true, deprecated: true } },
    location: { select: { id: true, text: true } },
} satisfies Prisma.SubjectSelect;

function findPublicSubject(subjectId: string) {
    return prisma.subject.findFirst({
        where: { id: subjectId, councilMeeting: { released: true } },
        select: subjectInterestSelect,
    });
}

/**
 * A subject can have a street or an area as its place. A preference holds
 * points alone, so such a place gives one point on it.
 */
async function getPlacePoint(locationId: string): Promise<[number, number] | null> {
    const [point] = await prisma.$queryRaw<{ lng: number | null; lat: number | null }[]>`
        SELECT ST_X(p.point) AS lng, ST_Y(p.point) AS lat
        FROM (SELECT ST_PointOnSurface("coordinates") AS point FROM "Location" WHERE "id" = ${locationId}) p
    `;
    return point && point.lng !== null && point.lat !== null ? [point.lng, point.lat] : null;
}

/** The subject whose page sent the reader to the signup (`?subject=`). */
export interface RequestedSubject {
    id: string;
    name: string;
    meetingId: string;
    topicId: string | null;
    location: Location | null;
}

/** The public subject of `cityId` with this id, or null for a stale, foreign or unreleased one. */
export async function getRequestedSubject(cityId: string, subjectId: string): Promise<RequestedSubject | null> {
    const id = subjectIdSchema.safeParse(subjectId);
    const subject = id.success ? await findPublicSubject(id.data) : null;
    if (!subject || subject.cityId !== cityId) return null;

    const { location } = subject;
    const coordinates = location && (await getPlacePoint(location.id));
    return {
        id: subject.id,
        name: subject.name,
        meetingId: subject.councilMeetingId,
        topicId: subject.topic?.id ?? null,
        location: location && coordinates ? { text: location.text, coordinates } : null,
    };
}

/**
 * Why a follow was refused. `not_subscribed`: the reader has no preference for
 * the municipality to add to, or no session. The signup is their way in.
 */
export type FollowSubjectRefusal = 'not_subscribed' | 'not_found';

/**
 * Add the topic and the place of a subject to the preference that the reader
 * has for its municipality. It only adds: nothing that the reader chose before
 * changes, and a second call finds nothing to add.
 */
export async function followSubject(input: string): Promise<Result<CityNotificationPreference, FollowSubjectRefusal>> {
    const user = await getCurrentUser();
    if (!user) return createError('not_subscribed');

    const id = subjectIdSchema.safeParse(input);
    const subject = id.success ? await findPublicSubject(id.data) : null;
    if (!subject) return createError('not_found');

    const preference = await prisma.$transaction(async (tx) => {
        // The lock of saveNotificationPreferences: a save, a delete and an add
        // of the same preference run one after the other.
        const [locked] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "NotificationPreference" WHERE "userId" = ${user.id} AND "cityId" = ${subject.cityId} FOR UPDATE
        `;
        if (!locked) return null;

        const saved = await tx.notificationPreference.findUniqueOrThrow({
            where: { id: locked.id },
            include: cityPreferenceInclude,
        });
        const missing = missingInterest(
            { topics: saved.interests, locations: saved.locations },
            subjectInterest(subject),
            { saved: true },
        );
        if (!missing.topic && !missing.location) return saved;

        // The reader gets a place of their own, as in the signup. A preference
        // owns its places: a save deletes the ones that it replaces, and the
        // place of the subject is a public record.
        const [place] = missing.location
            ? await tx.$queryRaw<{ id: string }[]>`
                INSERT INTO "Location" ("id", "text", "type", "coordinates")
                SELECT gen_random_uuid(), "text", 'point'::"LocationType", ST_PointOnSurface("coordinates") FROM "Location" WHERE "id" = ${missing.location.id}
                RETURNING id
            `
            : [];
        return tx.notificationPreference.update({
            where: { id: saved.id },
            data: {
                ...(missing.topic ? { interests: { connect: { id: missing.topic.id } } } : {}),
                ...(place ? { locations: { connect: { id: place.id } } } : {}),
            },
            include: cityPreferenceInclude,
        });
    });

    if (!preference) return createError('not_subscribed');
    return { success: true, data: preference };
}
