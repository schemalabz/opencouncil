import type { Offer } from '@prisma/client';
import { calculateOfferTotals } from '@/lib/pricing';
import { annualizeOffer, findReportContract, getOfferState, getReportContracts, periodsOverlap } from '@/lib/offers/state';
import { makeOffer } from '../../../../tests/helpers/builders';

describe('the contract of a report period', () => {
    const TIME_ZONE = 'Europe/Athens';
    const ended = makeOffer({ id: 'ended', startDay: '2025-12-04', endDay: '2026-12-03' });
    const extended = makeOffer({ id: 'extended', startDay: '2025-12-04', endDay: '2026-12-03', extendedUntilDay: '2026-12-31' });
    const renewal = makeOffer({ id: 'renewal', startDay: '2026-12-04', endDay: '2027-12-03' });

    const find = (offers: Offer[], from: string, to: string) => {
        const { contract, problem } = findReportContract(getReportContracts(offers, TIME_ZONE), { from, to });
        return contract?.offer.id ?? problem;
    };
    /** The order of the offers must not change the answer. */
    const expectBothOrders = (offers: Offer[], from: string, to: string, expected: string) => {
        expect(find(offers, from, to)).toBe(expected);
        expect(find([...offers].reverse(), from, to)).toBe(expected);
    };
    const daysOf = (offers: Offer[], timeZone = TIME_ZONE) => Object.fromEntries(
        getReportContracts(offers, timeZone).map(({ offer, startDay, lastDay }) => [offer.id, [startDay, lastDay]]));

    it.each([
        ['the whole contract', '2025-12-04', '2026-12-03', 'ended'],
        ['its first day', '2025-12-04', '2025-12-04', 'ended'],
        ['its last day', '2026-12-03', '2026-12-03', 'ended'],
        ['the first day of the renewal', '2026-12-04', '2026-12-04', 'renewal'],
        ['the last day of one and the first day of the other', '2026-12-03', '2026-12-04', 'reportPeriodSeveralContracts'],
        ['a day before the first contract', '2025-12-03', '2026-06-03', 'reportPeriodNoContract'],
        ['a day after the last contract', '2027-06-04', '2027-12-04', 'reportPeriodNoContract'],
    ])('reads a period of %s', (_name, from, to, expected) => {
        expectBothOrders([ended, renewal], from, to, expected);
    });

    it('says that a city has no contract, and not that the period is wrong', () => {
        expect(find([], '2026-01-01', '2026-06-30')).toBe('reportCityNoContract');
    });

    it('finds nothing in a gap between two contracts', () => {
        const later = makeOffer({ id: 'later', startDay: '2027-02-01', endDay: '2028-01-31' });
        expect(find([ended, later], '2026-12-10', '2027-01-20')).toBe('reportPeriodNoContract');
        expect(find([ended, later], '2026-12-01', '2026-12-31')).toBe('reportPeriodNoContract');
    });

    it('counts the extension of a contract', () => {
        expect(find([extended], '2026-06-04', '2026-12-31')).toBe('extended');
        expect(find([extended], '2026-06-04', '2027-01-01')).toBe('reportPeriodNoContract');
    });

    it('names both contracts when a period runs from an extension into the next contract', () => {
        const next = makeOffer({ id: 'next', startDay: '2027-01-01', endDay: '2027-12-31' });
        expectBothOrders([extended, next], '2026-12-15', '2027-01-15', 'reportPeriodSeveralContracts');
    });

    it.each([
        ['from the old term into the renewal', '2026-12-01', '2026-12-20', 'reportPeriodSeveralContracts'],
        ['that ends on the first day of the renewal', '2026-06-04', '2026-12-04', 'reportPeriodSeveralContracts'],
        ['inside the renewal', '2026-12-04', '2026-12-20', 'renewal'],
        ['up to the day before the renewal', '2026-06-04', '2026-12-03', 'extended'],
    ])('gives the days of a renewal to the renewal, for a period %s beside an extension', (_name, from, to, expected) => {
        expectBothOrders([extended, renewal], from, to, expected);
    });

    it.each([
        ['with shared days', '2026-05-01', '2026-10-31', 'reportPeriodSeveralContracts'],
        ['of shared days only', '2026-07-01', '2026-12-31', 'reportPeriodSeveralContracts'],
        ['before the shared days', '2026-01-01', '2026-06-30', 'first'],
        ['after the shared days', '2027-01-01', '2027-06-30', 'second'],
    ])('refuses to choose between two contracts with shared days in their terms, for a period %s', (_name, from, to, expected) => {
        const first = makeOffer({ id: 'first', startDay: '2026-01-01', endDay: '2026-12-31' });
        const second = makeOffer({ id: 'second', startDay: '2026-07-01', endDay: '2027-06-30' });
        expectBothOrders([first, second], from, to, expected);
    });

    it('leaves out an offer that nobody signed, and its start does not end an extension', () => {
        const unsigned = { ...renewal, agreed: false, adam: null };
        expect(daysOf([extended, unsigned])).toEqual({ extended: ['2025-12-04', '2026-12-31'] });
        expect(find([extended, unsigned], '2026-12-01', '2026-12-20')).toBe('extended');
        expect(find([unsigned], '2026-12-04', '2026-12-20')).toBe('reportCityNoContract');
    });

    describe('the last day of an extension', () => {
        const base = { startDay: '2026-01-01', endDay: '2026-06-30', extendedUntilDay: '2026-12-31' };
        const lastDay = (other: Parameters<typeof makeOffer>[0]) =>
            daysOf([makeOffer({ id: 'other', ...other }), makeOffer({ id: 'extended', ...base })]).extended[1];

        it.each([
            ['the day before a contract that starts during the extension', '2026-10-01', '2027-09-30', '2026-09-30'],
            ['the last day of the term, when the next contract starts inside the term', '2026-04-01', '2027-03-31', '2026-06-30'],
            ['the last day of the term, when a contract with the same first day has a longer term', '2026-01-01', '2026-12-31', '2026-06-30'],
            ['the date of the extension, when the next contract starts later', '2027-01-01', '2027-12-31', '2026-12-31'],
            ['the date of the extension, when the other contract ended before', '2025-01-01', '2025-12-31', '2026-12-31'],
            ['the date of the extension, when the other term ends inside the term', '2026-02-01', '2026-03-31', '2026-12-31'],
        ])('is %s', (_name, startDay, endDay, expected) => {
            expect(lastDay({ startDay, endDay })).toBe(expected);
        });

        it('is the last day of the term, when the extension date is before it', () => {
            expect(daysOf([makeOffer({ id: 'any', ...base, extendedUntilDay: '2026-03-01' })])).toEqual({ any: ['2026-01-01', '2026-06-30'] });
        });
    });

    // The stored date is the local midnight: the day before, in UTC, for Athens.
    it.each(['Europe/Athens', 'Europe/Paris', 'America/Toronto'])('reads the days in the zone of the city: %s', (timeZone) => {
        const offer = makeOffer({ id: 'any', startDay: '2025-12-04', endDay: '2026-06-30', timeZone });
        expect(daysOf([offer], timeZone)).toEqual({ any: ['2025-12-04', '2026-06-30'] });
    });
});

describe('contract extension', () => {
    const base = makeOffer({ startDay: '2025-10-15', endDay: '2026-10-14' });
    const extended = { ...base, extendedUntil: new Date('2026-12-14') };
    const afterEnd = new Date('2026-11-18T12:00:00Z');

    it('keeps the contract active until the extension date', () => {
        expect(getOfferState(base, afterEnd)).toBe('expired');
        expect(getOfferState(extended, afterEnd)).toBe('active');
        expect(getOfferState(extended, new Date('2026-12-16T12:00:00Z'))).toBe('expired');
    });

    it('ignores an extension date that is not after the end date', () => {
        const early = { ...base, extendedUntil: new Date('2026-06-01') };
        expect(getOfferState(early, new Date('2026-09-01T12:00:00Z'))).toBe('active');
    });

    it('counts the extension in the coverage period', () => {
        const renewal = makeOffer({ startDay: '2026-11-01', endDay: '2027-10-31', agreed: false });
        expect(periodsOverlap(base, renewal)).toBe(false);
        expect(periodsOverlap(extended, renewal)).toBe(true);
        expect(periodsOverlap(renewal, extended)).toBe(true);
    });

    it('spreads the same total over the extended period in the annualized revenue', () => {
        const priced = { ...base, platformPrice: 100, ingestionPerHourPrice: 10, hoursToIngest: 10, discountPercentage: 0, version: 3 };
        const pricedExtended = { ...priced, extendedUntil: new Date('2026-12-14') };
        // 12 months × 100 + 10 hours × 10 = 1300, in effect for 14 months.
        expect(calculateOfferTotals(pricedExtended).total).toBe(1300);
        expect(annualizeOffer(priced)).toBeCloseTo(1300);
        expect(annualizeOffer(pricedExtended)).toBeCloseTo((1300 / 14) * 12);
    });
});
