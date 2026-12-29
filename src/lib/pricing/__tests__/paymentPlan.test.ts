import { dayBounds } from '@/lib/dates/dayBounds';
import { localCalendarDate } from '@/lib/formatters/time';
import { calculateOfferTotals, getPaymentSchedule, paymentCount, type OfferPricingInput } from '@/lib/pricing';
import { inMachineZone, MACHINE_ZONES, onMachineIn } from '../../../../tests/helpers/machineZone';

const offer = (overrides: Partial<OfferPricingInput>): OfferPricingInput => ({
    startDate: new Date('2027-01-01'),
    endDate: new Date('2027-12-31'),
    platformPrice: 300,
    ingestionPerHourPrice: 9,
    hoursToIngest: 50,
    discountPercentage: 0,
    correctnessGuarantee: false,
    version: 5,
    hoursToGuarantee: null,
    meetingsToIngest: null,
    equipmentRentalPrice: null,
    physicalPresenceHours: null,
    timeZone: 'Europe/Athens',
    ...overrides,
});

/** The dates of an offer, stored as the midnight of its city. */
const term = (startDay: string, endDay: string, timeZone: string) =>
    ({ startDate: dayBounds(startDay, timeZone).start, endDate: dayBounds(endDay, timeZone).start, timeZone });

const dueDays = (input: OfferPricingInput) =>
    calculateOfferTotals(input).paymentPlan.map(p => localCalendarDate(p.dueDate, input.timeZone));

describe('getPaymentSchedule', () => {
    it('keeps two payments for offers before version 5', () => {
        expect(getPaymentSchedule(1)).toBe('halves');
        expect(getPaymentSchedule(4)).toBe('halves');
    });

    it('is quarterly from version 5', () => {
        expect(getPaymentSchedule(5)).toBe('quarterly');
    });
});

describe('paymentCount', () => {
    it('is one payment per three months, rounded up, and at least one', () => {
        expect(paymentCount(12, 5)).toBe(4);
        expect(paymentCount(3, 5)).toBe(1);
        expect(paymentCount(4, 5)).toBe(2);
        expect(paymentCount(5, 5)).toBe(2);
        expect(paymentCount(0, 5)).toBe(1);
        expect(paymentCount(26, 5)).toBe(9);
        expect(paymentCount(1, 5)).toBe(1);
    });

    it('is two for an earlier version, whatever the duration', () => {
        expect(paymentCount(26, 4)).toBe(2);
    });
});

describe('payment plan', () => {
    it('has four payments on Fridays for a 12-month offer of version 5', () => {
        const { paymentPlan, total } = calculateOfferTotals(offer({}));

        expect(paymentPlan).toHaveLength(4);
        expect(paymentPlan.map(p => p.amount)).toEqual([total / 4, total / 4, total / 4, total / 4]);
        expect(dueDays(offer({}))).toEqual([
            '2027-03-12',
            '2027-06-11',
            '2027-09-10',
            '2027-12-10',
        ]);
    });

    it('adds up to the total when the total does not divide to the cent', () => {
        // 12 × 300 + 50 × 9 = 4050, less 3.33% = 3915.135
        const { paymentPlan, total } = calculateOfferTotals(offer({ discountPercentage: 3.33 }));

        const sum = paymentPlan.reduce((acc, p) => acc + p.amount, 0);
        expect(Math.round(sum * 100)).toBe(Math.round(total * 100));
        expect(new Set(paymentPlan.slice(0, 3).map(p => p.amount)).size).toBe(1);
    });

    it('keeps the two payments of an offer of version 4', () => {
        expect(dueDays(offer({ version: 4 }))).toEqual(['2027-06-11', '2027-12-10']);
    });
});

describe.each(MACHINE_ZONES)('payment dates on a machine in %s', (machineZone) => {
    onMachineIn(machineZone);

    it.each([
        ['Europe/Athens', '2027-01-01', '2027-12-31', ['2027-03-12', '2027-06-11', '2027-09-10', '2027-12-10']],
        ['America/Toronto', '2027-01-01', '2027-12-31', ['2027-03-12', '2027-06-11', '2027-09-10', '2027-12-10']],
        // The 15 days before the end hold a change of the clocks: 28 March and 31 October 2027 in Athens.
        ['Europe/Athens', '2027-01-01', '2027-04-03', ['2027-03-19']],
        ['Europe/Athens', '2027-08-01', '2027-11-06', ['2027-10-22']],
        // 14 March and 7 November 2027 in Toronto.
        ['America/Toronto', '2027-01-01', '2027-03-20', ['2027-03-05']],
        ['America/Toronto', '2027-08-15', '2027-11-13', ['2027-10-29']],
        // The 15th day before the end is a Friday. The end is the day before in Athens, which gives the Friday before.
        ['Asia/Tokyo', '2027-01-01', '2027-03-20', ['2027-03-05']],
    ])('are the Fridays of a city in %s, for %s to %s', (timeZone, startDay, endDay, expected) => {
        expect(dueDays(offer(term(startDay, endDay, timeZone)))).toEqual(expected);
    });

    it('are the first instant of their day in the zone of the city', () => {
        const { paymentPlan } = calculateOfferTotals(offer(term('2027-01-01', '2027-03-31', 'America/Toronto')));
        expect(paymentPlan.map(p => p.dueDate.toISOString())).toEqual(['2027-03-12T05:00:00.000Z']);
    });

    // A letter is a signed document, and people read it in Greece: the dates that
    // a machine in Athens computed with its own calendar must not move.
    it('are those of the signed letters of Greek cities, for each start day of a year', () => {
        const lettersInAthens = (startDate: Date, endDate: Date, payments: number) => inMachineZone('Europe/Athens', () =>
            Array.from({ length: payments }, (_, i) => {
                const [start, end] = [startDate.getTime(), endDate.getTime()];
                const due = new Date(i === payments - 1 ? end : start + ((end - start) * (i + 1)) / payments);
                due.setDate(due.getDate() - 15);
                while (due.getDay() !== 5) due.setDate(due.getDate() - 1);
                return localCalendarDate(due, 'Europe/Athens');
            }));
        const day = (n: number) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);

        const moved: string[] = [];
        const paymentCounts = new Set<number>();
        for (let start = 0; start < 366; start++) {
            // Versions 1 to 4 have one payment schedule. Each start day takes one of them, and one length.
            const length = [364, 89, 180, 546, 790][start % 5];
            const dates = term(day(start), day(start + length), 'Europe/Athens');
            for (const version of [1 + start % 4, 5]) {
                const days = dueDays(offer({ ...dates, version }));
                paymentCounts.add(days.length);
                if (days.join() !== lettersInAthens(dates.startDate, dates.endDate, days.length).join()) {
                    moved.push(`version ${version}, ${day(start)} for ${length} days`);
                }
            }
        }
        expect(moved).toEqual([]);
        expect([...paymentCounts].sort()).toEqual([1, 2, 4, 6, 9]);
    });
});
