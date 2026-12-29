jest.mock('@/lib/db/cityTimezone', () => ({ getCityTimezone: jest.fn() }));

import { dayRangeToInstants } from '@/lib/dates/cityDateRange';
import { MACHINE_ZONES, onMachineIn } from '../../../../tests/helpers/machineZone';

describe.each(MACHINE_ZONES)('dayRangeToInstants on a machine in %s', (machineZone) => {
    onMachineIn(machineZone);

    it('reads a day as the start and a day as the end in the zone', () => {
        expect(dayRangeToInstants({ start: '2025-02-26', end: '2025-02-27' }, 'Europe/Athens'))
            .toEqual({ start: '2025-02-25T22:00:00.000Z', end: '2025-02-27T21:59:59.999Z' });
    });

    it('keeps a date-time as written, with or without a zone', () => {
        const range = { start: '2025-02-26T10:00:00Z', end: '2025-02-27T10:00:00' };
        expect(dayRangeToInstants(range, 'Europe/Athens')).toEqual(range);
    });

    it('reads a mixed range bound by bound', () => {
        expect(dayRangeToInstants({ start: '1970-01-01', end: '2026-10-05T14:03:12.000Z' }, 'UTC'))
            .toEqual({ start: '1970-01-01T00:00:00.000Z', end: '2026-10-05T14:03:12.000Z' });
    });
});
