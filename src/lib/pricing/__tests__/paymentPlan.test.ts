import { calculateOfferTotals, getPaymentSchedule, paymentCount, type OfferPricingInput } from '@/lib/pricing';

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
    ...overrides,
});

// Due dates are built with the machine's local calendar, so read them the same way.
const ymd = (d: Date) =>
    [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');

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
        for (const p of paymentPlan) expect(p.dueDate.getDay()).toBe(5);
        expect(paymentPlan.map(p => ymd(p.dueDate))).toEqual([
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
        const { paymentPlan } = calculateOfferTotals(offer({ version: 4 }));

        expect(paymentPlan.map(p => ymd(p.dueDate))).toEqual(['2027-06-11', '2027-12-10']);
    });
});
