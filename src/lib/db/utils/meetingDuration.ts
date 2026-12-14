import 'server-only';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db/prisma';

type MeetingRef = { cityId: string; id: string };

const key = (meeting: MeetingRef) => `${meeting.cityId}:${meeting.id}`;

/**
 * The transcript duration of each meeting in milliseconds: from the first
 * utterance to the last one. The database computes it and returns one row
 * per meeting. The utterances of a few hundred meetings are gigabytes in the
 * app, so a caller must not load them to measure a meeting.
 *
 * The returned function gives 0 for a meeting that has speaker segments and
 * no utterances, and null for a meeting that has no speaker segments.
 */
export async function getMeetingDurationsMs(
    meetings: MeetingRef[],
): Promise<(meeting: MeetingRef) => number | null> {
    const durations = new Map<string, number>();
    if (meetings.length === 0) return () => null;

    const meetingPairs = Prisma.join(
        meetings.map(m => Prisma.sql`(${m.cityId}::text, ${m.id}::text)`),
    );

    // Each bound reads both columns, as the app did when it computed this from
    // the loaded utterances: a row whose end is before its start counts the same.
    const rows = await prisma.$queryRaw<
        Array<{ cityId: string; meetingId: string; firstTimestamp: number | null; lastTimestamp: number | null }>
    >`
        WITH meeting_pairs("cityId", "meetingId") AS (VALUES ${meetingPairs})
        SELECT
            ss."cityId" AS "cityId",
            ss."meetingId" AS "meetingId",
            LEAST(MIN(u."startTimestamp"), MIN(u."endTimestamp")) AS "firstTimestamp",
            GREATEST(MAX(u."startTimestamp"), MAX(u."endTimestamp")) AS "lastTimestamp"
        FROM meeting_pairs mp
        JOIN "SpeakerSegment" ss
            ON ss."cityId" = mp."cityId" AND ss."meetingId" = mp."meetingId"
        LEFT JOIN "Utterance" u ON u."speakerSegmentId" = ss.id
        GROUP BY ss."cityId", ss."meetingId"
    `;

    for (const row of rows) {
        const durationMs = row.firstTimestamp !== null && row.lastTimestamp !== null
            ? (row.lastTimestamp - row.firstTimestamp) * 1000
            : 0;
        durations.set(key({ cityId: row.cityId, id: row.meetingId }), durationMs);
    }

    return meeting => durations.get(key(meeting)) ?? null;
}
