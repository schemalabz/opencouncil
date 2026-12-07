import { localCalendarDate } from '@/lib/formatters/time';

/** The calendar days the law gives a municipality to post the Πίνακας αποφάσεων after a meeting (Ν. 5314/2026, άρθρο 133 §2). */
export const TABLE_DEADLINE_DAYS = 5;

/** The last day on which the Πίνακας is posted in time, as a calendar date (YYYY-MM-DD) in the city's timezone. */
export function tableDeadlineDay(meetingDate: Date, timeZone: string): string {
    const [year, month, day] = localCalendarDate(meetingDate, timeZone).split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + TABLE_DEADLINE_DAYS)).toISOString().slice(0, 10);
}

/**
 * Where `now` stands against the days the law gives for the Πίνακας: before the
 * meeting began, inside the days (the day of the meeting and the five after it),
 * or after them. The days are calendar days in the city's timezone, whatever
 * hour the meeting began.
 */
export function tableDeadlineWindow(meetingDate: Date, timeZone: string, now: Date): 'before' | 'open' | 'closed' {
    if (now.getTime() < meetingDate.getTime()) return 'before';
    return localCalendarDate(now, timeZone) <= tableDeadlineDay(meetingDate, timeZone) ? 'open' : 'closed';
}
