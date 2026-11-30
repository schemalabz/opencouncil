import { tableDeadlineDay, tableDeadlineWindow } from '../deadline';

describe('the days the law gives for the Πίνακας αποφάσεων', () => {
    const tz = 'Europe/Athens';
    // 1 December 2026, 18:00 in Athens.
    const meeting = new Date('2026-12-01T16:00:00Z');

    it('ends on the fifth calendar day after the meeting, in the city\'s timezone', () => {
        expect(tableDeadlineDay(meeting, tz)).toBe('2026-12-06');
        // A meeting that begins at 23:30 local time counts from its local day, not the UTC one.
        expect(tableDeadlineDay(new Date('2026-12-01T21:30:00Z'), tz)).toBe('2026-12-06');
        expect(tableDeadlineDay(new Date('2026-12-01T22:30:00Z'), tz)).toBe('2026-12-07');
    });

    it('is not open before the meeting begins', () => {
        expect(tableDeadlineWindow(meeting, tz, new Date('2026-12-01T15:59:00Z'))).toBe('before');
        expect(tableDeadlineWindow(meeting, tz, new Date('2026-11-20T10:00:00Z'))).toBe('before');
    });

    it('is open from the meeting to the end of the fifth day, and closed after it', () => {
        expect(tableDeadlineWindow(meeting, tz, new Date('2026-12-01T16:00:00Z'))).toBe('open');
        expect(tableDeadlineWindow(meeting, tz, new Date('2026-12-06T21:59:00Z'))).toBe('open');
        expect(tableDeadlineWindow(meeting, tz, new Date('2026-12-06T22:00:00Z'))).toBe('closed');
    });
});
