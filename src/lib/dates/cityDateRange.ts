import "server-only";
import { getCityTimezone } from '@/lib/db/cityTimezone';
import { DEFAULT_TIMEZONE } from '@/lib/formatters/time';
import { isCalendarDay } from '@/lib/zod-schemas/dates';
import { dayBounds, hasDayBound, resolveDateRange, type DateRangeBounds } from './dayBounds';

/**
 * A date range of a city's list, with each calendar day read in the city's
 * time zone. A meeting at 00:00 Athens time on 26 February is stored as 22:00Z
 * on the 25th, so the UTC day would list it under the wrong date.
 *
 * Reads City.timezone only when a bound is a day. A caller that reads the
 * zone anyway passes it to resolveDateRange instead.
 */
export async function resolveCityDateRange(cityId: string, range: DateRangeBounds): Promise<{ from?: Date; to?: Date }> {
    return resolveDateRange(range, hasDayBound(range) ? await getCityTimezone(cityId) : DEFAULT_TIMEZONE);
}

/**
 * A range of ISO strings, with each calendar day read in `timeZone`: a day as
 * the start begins at the start of that day, and a day as the end runs to the
 * end of that day. A date-time passes unchanged, because its reader decides
 * its zone.
 */
export function dayRangeToInstants(range: { start: string; end: string }, timeZone: string): { start: string; end: string } {
    return {
        start: isCalendarDay(range.start) ? dayBounds(range.start, timeZone).start.toISOString() : range.start,
        end: isCalendarDay(range.end) ? dayBounds(range.end, timeZone).end.toISOString() : range.end,
    };
}

/**
 * A search date range, with each calendar day read in the time zone of the
 * searched city. A search over more than one city reads its days in
 * DEFAULT_TIMEZONE, as the landing map does. A date-time passes unchanged.
 */
export async function resolveSearchDayRange(cityIds: string[], range: { start: string; end: string }): Promise<{ start: string; end: string }> {
    if (!isCalendarDay(range.start) && !isCalendarDay(range.end)) return range;
    const timeZone = cityIds.length === 1 ? await getCityTimezone(cityIds[0]) : DEFAULT_TIMEZONE;
    return dayRangeToInstants(range, timeZone);
}
