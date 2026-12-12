import "server-only";
import prisma from '@/lib/db/prisma';
import { primaryMeetingWhere } from '@/lib/utils/bodyTier';
import { calculateMeetingDurationMs } from '@/lib/db/utils/meetingDuration';
import { dayBounds } from '@/lib/dates/dayBounds';
import { meetingLabel } from '@/lib/meetingName';
import type { ReportMeeting } from '@/lib/export/report-docx';

/**
 * The meetings that a contract of the city is charged for in a period of
 * calendar days (`YYYY-MM-DD`), oldest first. The progress report and the
 * contract tools of the MCP server both read this list, so they count the
 * same meetings and the same hours.
 *
 * The query reads the days in the city's zone, where a meeting at local
 * midnight belongs. The contract covers the municipality's own bodies. A
 * secondary body's meetings are free (#829), so they stay off the list.
 */
export async function getReportMeetings(
    city: { id: string; timezone: string },
    startDate: string,
    endDate: string,
): Promise<ReportMeeting[]> {
    const meetings = await prisma.councilMeeting.findMany({
        where: {
            cityId: city.id,
            dateTime: {
                gte: dayBounds(startDate, city.timezone).start,
                lte: dayBounds(endDate, city.timezone).end,
            },
            ...primaryMeetingWhere,
        },
        include: {
            administrativeBody: { select: { name: true, name_en: true } },
            speakerSegments: {
                select: {
                    utterances: {
                        select: { startTimestamp: true, endTimestamp: true },
                    },
                },
            },
            meetingOperator: {
                include: {
                    user: { select: { name: true } },
                },
            },
        },
        orderBy: { dateTime: 'asc' },
    });

    return meetings.map(m => ({
        id: m.id,
        cityId: m.cityId,
        // The report prints the date in its own column.
        name: meetingLabel(m, 'el', city.timezone, { date: false }),
        dateTime: m.dateTime,
        durationMs: m.speakerSegments.length > 0 ? calculateMeetingDurationMs(m) : null,
        operatorName: m.meetingOperator?.user.name || null,
    }));
}
