import 'server-only';

import { Prisma } from '@prisma/client';
import * as z from 'zod';
import prisma from '@/lib/db/prisma';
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
