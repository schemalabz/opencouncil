import type { Contract, ContractCity } from '@/lib/db/contracts';
import type { OfferTerms } from '@/lib/db/offerTerms';
import { contractPeriod, describeContract, describeContractUsage, describeOffer } from '@/lib/offers/contractView';
import type { UsageMeeting } from '@/lib/pricing/usage';
import { makeOffer } from '../../../../tests/helpers/builders';
import { MACHINE_ZONES, onMachineIn } from '../../../../tests/helpers/machineZone';

const HOUR_MS = 60 * 60 * 1000;

const city: ContractCity = { id: 'sample-city', name_municipality: 'Δήμος Δείγματος', timezone: 'Europe/Athens' };

// The year 2026 in Athens: the dates are stored as the local midnight.
const contract: Contract = {
    id: 'c1',
    createdAt: new Date('2025-12-01T10:00:00Z'),
    type: 'yearly',
    version: 3,
    startDate: new Date('2025-12-31T22:00:00Z'),
    endDate: new Date('2026-12-30T22:00:00Z'),
    platformPrice: 300,
    ingestionPerHourPrice: 9,
    hoursToIngest: 100,
    discountPercentage: 10,
    meetingsToIngest: null,
    hoursToGuarantee: 100,
    cityId: 'sample-city',
    correctnessGuarantee: true,
    equipmentRentalPrice: null,
    equipmentRentalName: null,
    physicalPresenceHours: null,
    physicalPresenceMinimumCharge: false,
    agreed: false,
    adam: '26SYMV000000001',
    extendedUntil: null,
    extensionAdam: null,
};

function meeting(dateTime: string, hours: number | null): UsageMeeting {
    return { dateTime: new Date(dateTime), durationMs: hours === null ? null : hours * HOUR_MS, operatorName: null };
}

describe('describeContract', () => {
    it('gives the period as days of the city, the prices and the ceiling', () => {
        expect(describeContract(contract, city, new Date('2026-06-01T12:00:00Z'))).toEqual({
            id: 'c1',
            cityId: 'sample-city',
            city: 'Δήμος Δείγματος',
            type: 'yearly',
            state: 'active',
            agreed: false,
            adam: '26SYMV000000001',
            extensionAdam: null,
            startDate: '2026-01-01',
            endDate: '2026-12-31',
            extendedUntil: null,
            prices: {
                platformPerMonth: 300,
                perMeetingHour: 9,
                correctness: { price: 11, per: 'hour' },
                equipmentRentalPerMonth: null,
                physicalPresencePerHour: null,
                physicalPresenceMinimumCharge: false,
                discountPercentage: 10,
            },
            ceiling: {
                months: 12,
                hours: 100,
                operatorHours: 0,
                platform: 3600,
                meetingHours: 900,
                correctness: 1100,
                equipmentRental: 0,
                physicalPresence: 0,
                subtotal: 5600,
                discount: 560,
                total: 5040,
            },
        });
    });

    it('describes an agreed contract with no ΑΔΑΜ and no city', () => {
        const agreed = describeContract({ ...contract, agreed: true, adam: null, cityId: null }, undefined, new Date('2027-06-01T12:00:00Z'));
        expect(agreed).toMatchObject({ cityId: null, city: null, state: 'expired', agreed: true, adam: null });
    });
});

describe.each(MACHINE_ZONES)('the days of a contract, on a machine in %s', (machineZone) => {
    onMachineIn(machineZone);

    describe.each([
        ['Europe/Athens', '2026-12-31T21:59:59Z', '2026-12-31T22:00:00Z'],
        ['America/Toronto', '2027-01-01T04:59:59Z', '2027-01-01T05:00:00Z'],
        // Midnight in Tokyo is the day before in Athens.
        ['Asia/Tokyo', '2026-12-31T14:59:59Z', '2026-12-31T15:00:00Z'],
    ])('for a city in %s', (timezone, lastInstant, nextDay) => {
        const zonedCity: ContractCity = { ...city, timezone };

        it('decide the state on the last day', () => {
            const stateAt = (now: string) => describeContract(makeOffer({ timeZone: timezone }), zonedCity, new Date(now)).state;
            expect(stateAt(lastInstant)).toBe('active');
            expect(stateAt(nextDay)).toBe('expired');
        });

        it('are the days of the city', () => {
            const extended = makeOffer({ extendedUntilDay: '2027-03-31', timeZone: timezone });
            expect(describeContract(extended, zonedCity)).toMatchObject({ startDate: '2026-01-01', endDate: '2026-12-31', extendedUntil: '2027-03-31' });
            expect(contractPeriod(extended, zonedCity)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
        });
    });
});

describe('describeContractUsage', () => {
    const meetings = [
        meeting('2026-01-15T16:00:00Z', 2),
        // 00:30 on 1 February in Athens.
        meeting('2026-01-31T22:30:00Z', 1.5),
        meeting('2026-03-10T16:00:00Z', null),
    ];

    it('prices a half-year as the progress report does, and the use of each month alone', () => {
        expect(describeContractUsage(contract, city, { from: '2026-01-01', to: '2026-06-30' }, meetings)).toEqual({
            contractId: 'c1',
            cityId: 'sample-city',
            adam: '26SYMV000000001',
            period: { from: '2026-01-01', to: '2026-06-30', months: 6 },
            usage: { meetings: 3, hours: 3.5, operatorHours: 0 },
            amount: {
                platform: 1800,
                meetingHours: 31.5,
                correctness: 38.5,
                equipmentRental: 0,
                physicalPresence: 0,
                subtotal: 1870,
                discount: 187,
                total: 1683,
            },
            byMonth: [
                { month: '2026-01', meetings: 1, hours: 2, operatorHours: 0, usageAmount: 36 },
                { month: '2026-02', meetings: 1, hours: 1.5, operatorHours: 0, usageAmount: 27 },
                { month: '2026-03', meetings: 1, hours: 0, operatorHours: 0, usageAmount: 0 },
            ],
        });
    });

    it('counts twelve months for the period of the contract', () => {
        const period = contractPeriod(contract, city);
        expect(period).toEqual({ from: '2026-01-01', to: '2026-12-31' });
        expect(describeContractUsage(contract, city, period, []).period.months).toBe(12);
    });
});

describe('describeContract, for an offer with no city on the site', () => {
    it('reads the days in the zone of the offer form, not in UTC', () => {
        expect(describeContract({ ...contract, cityId: null }, undefined)).toMatchObject({ city: null, startDate: '2026-01-01', endDate: '2026-12-31' });
    });
});

describe('describeOffer', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const signed: OfferTerms = { ...contract, recipientName: 'Δήμος Δείγματος', equipmentRentalDescription: null };
    const pending: OfferTerms = { ...signed, id: 'p1', adam: null, createdAt: new Date('2025-11-01T10:00:00Z') };

    it('adds the terms of the offer letter and its address to the view of the contract', () => {
        expect(describeOffer(signed, city, [signed, pending], 'https://site.test', now)).toMatchObject({
            ...describeContract(contract, city, now),
            signed: true,
            supersededBy: null,
            recipientName: 'Δήμος Δείγματος',
            pricingVersion: 3,
            correctnessGuarantee: true,
            hoursToGuarantee: 100,
            url: 'https://site.test/offer-letter/c1',
        });
    });

    it('marks a pending offer that a signed offer of the same period replaced', () => {
        expect(describeOffer(pending, city, [signed, pending], 'https://site.test', now))
            .toMatchObject({ state: 'superseded', supersededBy: 'c1', signed: false });
        expect(describeOffer(pending, city, [pending], 'https://site.test', now))
            .toMatchObject({ state: 'pending', supersededBy: null });
    });
});
