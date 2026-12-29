/** @jest-environment node */
import type { Offer } from '@prisma/client';
import { makeOffer } from '../../../../tests/helpers/builders';
import { MACHINE_ZONES, onMachineIn } from '../../../../tests/helpers/machineZone';

type Condition = { not?: null; lte?: Date; gte?: Date };
type Where = { OR?: Where[] } & { [K in keyof Offer]?: Condition | Offer[K] };

const mockOffers: Offer[] = [];
const mockCities = [
    { id: 'athens', name_municipality: 'Δήμος Αθηναίων', timezone: 'Europe/Athens' },
    { id: 'toronto', name_municipality: 'City of Toronto', timezone: 'America/Toronto' },
];

/** The conditions that the queries of an offer use. */
function mockMatches(offer: Offer, { OR, ...where }: Where = {}): boolean {
    return (!OR || OR.some(part => mockMatches(offer, part))) && Object.entries(where).every(([key, condition]) => {
        const value = offer[key as keyof Offer];
        if (condition === null || typeof condition !== 'object' || condition instanceof Date) return value === condition;
        const { not, lte, gte } = condition as Condition;
        return (not === undefined || value !== null)
            && (!lte || (value !== null && value <= lte))
            && (!gte || (value !== null && value >= gte));
    });
}

jest.mock('../prisma', () => ({
    __esModule: true,
    default: {
        offer: {
            findMany: async ({ where, orderBy }: { where?: Where; orderBy?: unknown } = {}) => {
                const newestFirst = JSON.stringify(orderBy ?? '').includes('"startDate":"desc"');
                return mockOffers.filter(offer => mockMatches(offer, where))
                    .sort((a, b) => (a.startDate.getTime() - b.startDate.getTime()) * (newestFirst ? -1 : 1));
            },
            findUnique: async ({ where }: { where: { id: string } }) => mockOffers.find(offer => offer.id === where.id) ?? null,
        },
        city: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) => mockCities.filter(city => where.id.in.includes(city.id)),
        },
    },
}));
jest.mock('../../auth', () => ({ withUserAuthorizedToEdit: jest.fn() }));

import { getActiveContractAdamByCity, getOffer, getOffers } from '../offers';

beforeEach(() => { mockOffers.length = 0; });

describe.each(MACHINE_ZONES)('getActiveContractAdamByCity on a machine in %s', (machineZone) => {
    onMachineIn(machineZone);
    afterEach(() => jest.useRealTimers());

    const adamAt = (now: string) => {
        jest.useFakeTimers({ now: new Date(now) });
        return getActiveContractAdamByCity();
    };

    it.each([
        ['the term', { endDay: '2026-12-31' }],
        ['an extension', { endDay: '2026-09-30', extendedUntilDay: '2026-12-31' }],
    ])('keeps the ΑΔΑΜ until the end of the last day in the city, with the end of %s', async (_name, days) => {
        mockOffers.push(
            makeOffer({ id: 'a', cityId: 'athens', adam: '26SYMV1', ...days }),
            makeOffer({ id: 't', cityId: 'toronto', adam: '26SYMV2', ...days, timeZone: 'America/Toronto' }),
        );
        expect(await adamAt('2026-12-31T21:59:59Z')).toEqual({ athens: '26SYMV1', toronto: '26SYMV2' });
        expect(await adamAt('2026-12-31T22:00:00Z')).toEqual({ toronto: '26SYMV2' });
        expect(await adamAt('2027-01-01T04:59:59Z')).toEqual({ toronto: '26SYMV2' });
        expect(await adamAt('2027-01-01T05:00:00Z')).toEqual({});
    });

    it('takes the ΑΔΑΜ of the renewal from the first instant of its first day', async () => {
        mockOffers.push(
            makeOffer({ id: 'old', cityId: 'athens', adam: '25SYMV1', startDay: '2025-12-04', endDay: '2026-12-03', extendedUntilDay: '2027-01-31' }),
            makeOffer({ id: 'renewal', cityId: 'athens', adam: '26SYMV1', startDay: '2026-12-04', endDay: '2027-12-03' }),
        );
        expect(await adamAt('2026-12-03T21:59:59Z')).toEqual({ athens: '25SYMV1' });
        expect(await adamAt('2026-12-03T22:00:00Z')).toEqual({ athens: '26SYMV1' });
    });

    it('leaves out a contract with no ΑΔΑΜ or no city', async () => {
        mockOffers.push(
            makeOffer({ id: 'agreed', cityId: 'athens', agreed: true, adam: null }),
            makeOffer({ id: 'empty', cityId: 'athens', agreed: true, adam: '' }),
            makeOffer({ id: 'no-city', cityId: null, adam: '26SYMV1' }),
        );
        expect(await adamAt('2026-06-01T12:00:00Z')).toEqual({});
    });
});

describe('the zone of an offer', () => {
    beforeEach(() => {
        mockOffers.push(
            makeOffer({ id: 't', cityId: 'toronto' }),
            makeOffer({ id: 'no-city', cityId: null }),
            makeOffer({ id: 'gone', cityId: 'deleted-city' }),
        );
    });

    it.each([
        ['t', 'America/Toronto'],
        ['no-city', 'Europe/Athens'],
        ['gone', 'Europe/Athens'],
    ])('getOffer gives %s with the zone %s, and no other field of the city', async (id, timeZone) => {
        expect(await getOffer(id)).toEqual({ ...mockOffers.find(offer => offer.id === id), timeZone });
    });

    it('getOffers gives each offer its zone', async () => {
        expect((await getOffers()).map(({ id, timeZone }) => [id, timeZone]))
            .toEqual([['t', 'America/Toronto'], ['no-city', 'Europe/Athens'], ['gone', 'Europe/Athens']]);
    });
});
