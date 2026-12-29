import "server-only";
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db/prisma';
import { isSigned } from '@/lib/offers/state';

/**
 * The fields of an offer that state the contract: the period, the prices and
 * the ΑΔΑΜ. The names and the contact details of the people on an offer are
 * not among them, so a reader of a contract never gets them.
 */
export const contractSelect = {
    id: true,
    createdAt: true,
    type: true,
    version: true,
    startDate: true,
    endDate: true,
    platformPrice: true,
    ingestionPerHourPrice: true,
    hoursToIngest: true,
    discountPercentage: true,
    meetingsToIngest: true,
    hoursToGuarantee: true,
    cityId: true,
    correctnessGuarantee: true,
    equipmentRentalPrice: true,
    equipmentRentalName: true,
    physicalPresenceHours: true,
    physicalPresenceMinimumCharge: true,
    agreed: true,
    adam: true,
    extendedUntil: true,
    extensionAdam: true,
} satisfies Prisma.OfferSelect;

export type Contract = Prisma.OfferGetPayload<{ select: typeof contractSelect }>;

const contractCitySelect = {
    id: true,
    name_municipality: true,
    timezone: true,
} satisfies Prisma.CitySelect;

export type ContractCity = Prisma.CityGetPayload<{ select: typeof contractCitySelect }>;

/** Every offer that is signed or agreed, or those of one city, oldest period first. */
export async function getContracts(cityId?: string): Promise<Contract[]> {
    const offers = await prisma.offer.findMany({
        where: { ...(cityId ? { cityId } : {}), OR: [{ agreed: true }, { adam: { not: null } }] },
        select: contractSelect,
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    // An empty ΑΔΑΜ passes the query but does not sign an offer.
    return offers.filter(isSigned);
}

/** One signed or agreed offer, or null. */
export async function getContract(id: string): Promise<Contract | null> {
    const offer = await prisma.offer.findUnique({ where: { id }, select: contractSelect });
    return offer && isSigned(offer) ? offer : null;
}

export async function getContractCities(cityIds: string[]): Promise<Map<string, ContractCity>> {
    const cities = await prisma.city.findMany({ where: { id: { in: cityIds } }, select: contractCitySelect });
    return new Map(cities.map(city => [city.id, city]));
}
