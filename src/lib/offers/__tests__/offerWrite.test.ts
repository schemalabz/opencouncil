import { changedOfferTerms, OfferTermsError, resolveOfferTerms, type OfferTermsData } from '@/lib/offers/offerWrite';
import { CURRENT_OFFER_VERSION } from '@/lib/pricing/config';
import { dayBounds } from '@/lib/dates/dayBounds';
import { makeOffer } from '../../../../tests/helpers/builders';

const ATHENS = 'Europe/Athens';

const required = {
    recipientName: 'Δήμος Δείγματος',
    startDate: '2027-01-01',
    endDate: '2027-12-31',
    platformPrice: 300,
    ingestionPerHourPrice: 9,
    hoursToIngest: 100,
};

// The year 2026 in Athens: the dates are stored as the local midnight.
const stored: OfferTermsData = {
    type: 'pilot',
    version: 3,
    startDate: new Date('2025-12-31T22:00:00Z'),
    endDate: new Date('2026-12-30T22:00:00Z'),
    recipientName: 'Δήμος Δείγματος',
    platformPrice: 300,
    ingestionPerHourPrice: 9,
    hoursToIngest: 100,
    discountPercentage: 10,
    meetingsToIngest: null,
    hoursToGuarantee: 80,
    cityId: 'sample-city',
    correctnessGuarantee: true,
    equipmentRentalPrice: null,
    equipmentRentalName: null,
    equipmentRentalDescription: null,
    physicalPresenceHours: null,
    physicalPresenceMinimumCharge: false,
    agreed: false,
    adam: null,
    extendedUntil: null,
    extensionAdam: null,
};

describe('resolveOfferTerms, for a new offer', () => {
    it('stores each day as the local midnight of the city, at the current pricing version', () => {
        const terms = resolveOfferTerms(null, required, ATHENS);
        expect(terms.startDate).toEqual(new Date('2026-12-31T22:00:00Z'));
        expect(terms.endDate).toEqual(new Date('2027-12-30T22:00:00Z'));
        expect(terms).toMatchObject({
            version: CURRENT_OFFER_VERSION, type: 'pilot', discountPercentage: 0, cityId: null,
            correctnessGuarantee: false, hoursToGuarantee: null, agreed: false, adam: null, extendedUntil: null,
        });
    });

    it('names the terms that a new offer misses', () => {
        expect(() => resolveOfferTerms(null, { recipientName: 'Δήμος Δείγματος', startDate: '2027-01-01' }, ATHENS))
            .toThrow('A new offer needs endDate, platformPrice, ingestionPerHourPrice, hoursToIngest.');
    });

    it('reviews every hour when the review is on and the call gives no hours', () => {
        expect(resolveOfferTerms(null, { ...required, correctnessGuarantee: true }, ATHENS).hoursToGuarantee).toBe(100);
        expect(resolveOfferTerms(null, { ...required, correctnessGuarantee: true, hoursToGuarantee: 40 }, ATHENS).hoursToGuarantee).toBe(40);
    });

    it('refuses terms that contradict each other', () => {
        const refused = (input: object) => expect(() => resolveOfferTerms(null, { ...required, ...input }, ATHENS)).toThrow(OfferTermsError);
        refused({ endDate: '2026-12-31' });
        refused({ extendedUntil: '2027-12-31' });
        refused({ correctnessGuarantee: true, hoursToGuarantee: 101 });
        refused({ hoursToGuarantee: 40 });
        refused({ physicalPresenceMinimumCharge: true });
    });

    it('stores no physical presence and no rental price as null, and keeps the minimum charge with the presence', () => {
        expect(resolveOfferTerms(null, { ...required, physicalPresenceHours: 0, equipmentRentalPrice: 0 }, ATHENS))
            .toMatchObject({ physicalPresenceHours: null, physicalPresenceMinimumCharge: false, equipmentRentalPrice: null });
        expect(resolveOfferTerms(null, { ...required, physicalPresenceHours: 20, physicalPresenceMinimumCharge: true }, ATHENS))
            .toMatchObject({ physicalPresenceHours: 20, physicalPresenceMinimumCharge: true });
    });
});

describe('resolveOfferTerms, for a stored offer', () => {
    it('changes only the terms of the call, and keeps the pricing version', () => {
        const next = resolveOfferTerms(stored, { adam: '26SYMV000000001' }, ATHENS);
        expect(changedOfferTerms(stored, next)).toEqual({ adam: '26SYMV000000001' });
        expect(next.version).toBe(3);
    });

    it('reports no change when the call repeats the stored terms', () => {
        const next = resolveOfferTerms(stored, { startDate: '2026-01-01', endDate: '2026-12-31', platformPrice: 300 }, ATHENS);
        expect(changedOfferTerms(stored, next)).toEqual({});
    });

    // Rows that an older form saved: UTC midnights, and the time of the day at which someone saved the offer.
    const oldRow = (time: string): OfferTermsData => ({
        ...stored,
        startDate: new Date(`2026-01-01T${time}Z`),
        endDate: new Date(`2026-12-31T${time}Z`),
        extendedUntil: new Date(`2027-03-31T${time}Z`),
    });

    it.each(['00:00:00', '09:41:12'])('keeps the stored dates of a row at %sZ when the call repeats their days', (time) => {
        const old = oldRow(time);
        const next = resolveOfferTerms(old, {
            startDate: '2026-01-01', endDate: '2026-12-31', extendedUntil: '2027-03-31', adam: '26SYMV000000001',
        }, ATHENS);
        expect(changedOfferTerms(old, next)).toEqual({ adam: '26SYMV000000001' });
    });

    it('stores the midnight of a different day, and keeps the other dates of the row', () => {
        const old = oldRow('09:41:12');
        const next = resolveOfferTerms(old, { startDate: '2026-01-02', endDate: '2026-12-31', extendedUntil: '2027-03-31' }, ATHENS);
        expect(changedOfferTerms(old, next)).toEqual({ startDate: new Date('2026-01-01T22:00:00Z') });
    });

    it('compares the days of a stored date and of a new date, and not their times', () => {
        const old = oldRow('09:41:12');
        const oneDay = resolveOfferTerms(old, { startDate: '2026-01-01', endDate: '2026-01-01' }, ATHENS);
        expect(changedOfferTerms(old, oneDay)).toEqual({ endDate: new Date('2025-12-31T22:00:00Z') });
        expect(() => resolveOfferTerms(old, { endDate: '2027-03-31', extendedUntil: '2027-03-31' }, ATHENS))
            .toThrow('extendedUntil must be after endDate');
    });

    // Midnight in Tokyo is the day before in Athens.
    describe('with a city in Tokyo', () => {
        const TOKYO = 'Asia/Tokyo';
        const inTokyo = makeOffer({ extendedUntilDay: '2027-03-31', timeZone: TOKYO });

        it('keeps the stored dates of a row at 05:00 in Tokyo when the call repeats their days', () => {
            const old = {
                ...inTokyo,
                startDate: new Date('2025-12-31T20:00:00Z'), endDate: new Date('2026-12-30T20:00:00Z'), extendedUntil: new Date('2027-03-30T20:00:00Z'),
            };
            const next = resolveOfferTerms(old, { startDate: '2026-01-01', endDate: '2026-12-31', extendedUntil: '2027-03-31' }, TOKYO);
            expect(changedOfferTerms(old, next)).toEqual({});
        });

        it('refuses an extension that ends on the last day of the contract', () => {
            expect(() => resolveOfferTerms(inTokyo, { extendedUntil: '2026-12-31' }, TOKYO)).toThrow('extendedUntil must be after endDate');
        });

        it('accepts an extension of one day after a stored end that is not a midnight', () => {
            // 09:00 on 31 December in Tokyo. The next midnight of Tokyo is on 31 December in Athens.
            const old = { ...inTokyo, endDate: new Date('2026-12-31T00:00:00Z'), extendedUntil: null };
            expect(changedOfferTerms(old, resolveOfferTerms(old, { extendedUntil: '2027-01-01' }, TOKYO)))
                .toEqual({ extendedUntil: dayBounds('2027-01-01', TOKYO).start });
        });

        it.each([ATHENS, 'America/Toronto'])('keeps the days when the offer moves to a city in %s', (newZone) => {
            const midnight = (day: string) => dayBounds(day, newZone).start;
            expect(changedOfferTerms(inTokyo, resolveOfferTerms(inTokyo, {}, newZone, TOKYO)))
                .toEqual({ startDate: midnight('2026-01-01'), endDate: midnight('2026-12-31'), extendedUntil: midnight('2027-03-31') });
        });
    });

    it('records an extension, and refuses one that ends on the last day of the contract', () => {
        const next = resolveOfferTerms(stored, { extendedUntil: '2027-03-31', extensionAdam: '27SYMV000000002' }, ATHENS);
        expect(changedOfferTerms(stored, next)).toEqual({ extendedUntil: new Date('2027-03-30T21:00:00Z'), extensionAdam: '27SYMV000000002' });
        expect(() => resolveOfferTerms(stored, { extendedUntil: '2026-12-31' }, ATHENS)).toThrow(OfferTermsError);
    });

    it('removes an optional term with null', () => {
        const signed = { ...stored, adam: '26SYMV000000001', extendedUntil: new Date('2027-03-30T21:00:00Z') };
        expect(changedOfferTerms(signed, resolveOfferTerms(signed, { adam: null, extendedUntil: null }, ATHENS)))
            .toEqual({ adam: null, extendedUntil: null });
    });

    it('removes the reviewed hours when the review stops, and refuses a ceiling under the reviewed hours', () => {
        expect(changedOfferTerms(stored, resolveOfferTerms(stored, { correctnessGuarantee: false }, ATHENS)))
            .toEqual({ correctnessGuarantee: false, hoursToGuarantee: null });
        expect(() => resolveOfferTerms(stored, { hoursToIngest: 50 }, ATHENS)).toThrow('hoursToGuarantee (80) is above hoursToIngest (50).');
    });

    it('leaves terms that already contradict each other when the call does not name them', () => {
        const old = { ...stored, hoursToGuarantee: 120, extendedUntil: new Date('2026-06-30T21:00:00Z') };
        expect(changedOfferTerms(old, resolveOfferTerms(old, { agreed: true }, ATHENS))).toEqual({ agreed: true });
    });

    it('treats a term that repeats the stored value as absent', () => {
        const legacy = { ...stored, version: 1, hoursToGuarantee: null, meetingsToIngest: 12 };
        expect(changedOfferTerms(legacy, resolveOfferTerms(legacy, { correctnessGuarantee: true, agreed: true }, ATHENS))).toEqual({ agreed: true });
        const noHours = { ...stored, hoursToGuarantee: null };
        expect(changedOfferTerms(noHours, resolveOfferTerms(noHours, { correctnessGuarantee: true, endDate: '2026-12-31' }, ATHENS))).toEqual({});
    });

    it('removes the texts of the rental with its price, and keeps a text that the call sets', () => {
        const rented = { ...stored, equipmentRentalPrice: 80, equipmentRentalName: 'Κάμερες', equipmentRentalDescription: 'Δύο κάμερες' };
        expect(changedOfferTerms(rented, resolveOfferTerms(rented, { equipmentRentalPrice: null }, ATHENS)))
            .toEqual({ equipmentRentalPrice: null, equipmentRentalName: null, equipmentRentalDescription: null });
        expect(changedOfferTerms(rented, resolveOfferTerms(rented, { equipmentRentalPrice: 0, equipmentRentalName: 'Μικρόφωνα' }, ATHENS)))
            .toEqual({ equipmentRentalPrice: null, equipmentRentalName: 'Μικρόφωνα', equipmentRentalDescription: null });
    });

    it('leaves a stored zero and a stored minimum charge when the call does not name them', () => {
        const old = { ...stored, physicalPresenceHours: 0, physicalPresenceMinimumCharge: true, equipmentRentalPrice: 0 };
        expect(changedOfferTerms(old, resolveOfferTerms(old, { adam: '26SYMV000000001' }, ATHENS))).toEqual({ adam: '26SYMV000000001' });
    });

    it('refuses a change to the review of an offer of pricing version 1, and leaves its meetings as they are', () => {
        const legacy = { ...stored, version: 1, hoursToGuarantee: null, meetingsToIngest: 12 };
        expect(() => resolveOfferTerms(legacy, { correctnessGuarantee: false }, ATHENS)).toThrow(OfferTermsError);
        expect(changedOfferTerms(legacy, resolveOfferTerms(legacy, { discountPercentage: 20 }, ATHENS))).toEqual({ discountPercentage: 20 });
    });
});
