import {
    calculateUsagePricing,
    measureUsage,
    measureUsageByMonth,
    type UsageMeeting,
    type UsagePricingOffer,
} from '@/lib/pricing/usage';

const HOUR_MS = 60 * 60 * 1000;

const offer: UsagePricingOffer = {
    platformPrice: 300,
    ingestionPerHourPrice: 9,
    discountPercentage: 10,
    correctnessGuarantee: true,
    version: 3,
    equipmentRentalPrice: null,
    physicalPresenceHours: null,
};

function meeting(dateTime: string, hours: number | null, operatorName: string | null = null): UsageMeeting {
    return { dateTime: new Date(dateTime), durationMs: hours === null ? null : hours * HOUR_MS, operatorName };
}

describe('measureUsage', () => {
    it('counts each meeting, and no hours for a meeting without a transcript', () => {
        expect(measureUsage([meeting('2026-01-15T16:00:00Z', 2), meeting('2026-03-10T16:00:00Z', null)], false))
            .toEqual({ meetings: 2, hours: 2, operatorHours: 0 });
    });

    it('counts operator hours only for a meeting that had an operator', () => {
        const meetings = [meeting('2026-01-15T16:00:00Z', 2, 'Operator'), meeting('2026-02-15T16:00:00Z', 3)];
        expect(measureUsage(meetings, false)).toEqual({ meetings: 2, hours: 5, operatorHours: 2 });
    });

    it('charges a short meeting with an operator as one hour with the minimum charge', () => {
        const meetings = [meeting('2026-01-15T16:00:00Z', 0.5, 'Operator')];
        expect(measureUsage(meetings, true).operatorHours).toBe(1);
        expect(measureUsage(meetings, false).operatorHours).toBe(0.5);
    });
});

describe('measureUsageByMonth', () => {
    it('puts a meeting in the month of its day in the zone of the city', () => {
        // 22:30 UTC on 31 January is 00:30 on 1 February in Athens.
        const byMonth = measureUsageByMonth(
            [meeting('2026-01-15T16:00:00Z', 2), meeting('2026-01-31T22:30:00Z', 1.5)],
            'Europe/Athens',
            false,
        );
        expect([...byMonth]).toEqual([
            ['2026-01', { meetings: 1, hours: 2, operatorHours: 0 }],
            ['2026-02', { meetings: 1, hours: 1.5, operatorHours: 0 }],
        ]);
    });
});

describe('calculateUsagePricing', () => {
    const usage = { meetings: 3, hours: 3.5, operatorHours: 0 };

    it('adds the fixed prices of the months to the use, then takes the discount', () => {
        expect(calculateUsagePricing(offer, 6, usage)).toEqual({
            platformCost: 1800,
            ingestionCost: 31.5,
            correctnessCost: 38.5,
            equipmentRentalCost: 0,
            physicalPresenceCost: 0,
            subtotal: 1870,
            discount: 187,
            total: 1683,
        });
    });

    it('prices the use alone with zero months', () => {
        expect(calculateUsagePricing(offer, 0, usage)).toMatchObject({ platformCost: 0, subtotal: 70, total: 63 });
    });

    it('charges the correctness guarantee of a version 1 offer for each meeting', () => {
        expect(calculateUsagePricing({ ...offer, version: 1 }, 0, usage).correctnessCost).toBe(240);
    });

    it('charges equipment for each month and physical presence for the operator hours', () => {
        const withPresence = { ...offer, correctnessGuarantee: false, equipmentRentalPrice: 50, physicalPresenceHours: 10, version: 1 };
        expect(calculateUsagePricing(withPresence, 6, { meetings: 1, hours: 2, operatorHours: 2 }))
            .toMatchObject({ equipmentRentalCost: 300, physicalPresenceCost: 50 });
    });

    it('charges no physical presence on an offer without it', () => {
        expect(calculateUsagePricing(offer, 0, { meetings: 1, hours: 2, operatorHours: 2 }).physicalPresenceCost).toBe(0);
    });
});
