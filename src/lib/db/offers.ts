"use server";
import { Offer } from '@prisma/client';
import prisma from "./prisma";
import { withUserAuthorizedToEdit } from "../auth";
import { validateAdam } from "../zod-schemas/offer";
import { isSigned, getOfferState, getSupersedingOffer, type OfferInZone } from "../offers/state";
import { offerTimeZone } from "../offers/contractView";
import { getContractCities, getContracts } from "./contracts";

/** Gives each offer the zone of its city. */
async function inCityZones<T extends Pick<Offer, 'cityId'>>(offers: T[]): Promise<(T & { timeZone: string })[]> {
    const cities = await getContractCities([...new Set(offers.flatMap(offer => offer.cityId ?? []))]);
    return offers.map(offer => ({ ...offer, timeZone: offerTimeZone(cities.get(offer.cityId ?? '')) }));
}

export async function createOffer(offerData: Omit<Offer, 'id' | 'createdAt' | 'updatedAt'>): Promise<Offer> {
    await withUserAuthorizedToEdit({});
    validateAdam(offerData.adam);
    validateAdam(offerData.extensionAdam);
    try {
        const newOffer = await prisma.offer.create({
            data: offerData,
        });
        return newOffer;
    } catch (error) {
        console.error('Error creating offer:', error);
        throw new Error('Failed to create offer');
    }
}

export async function updateOffer(id: string, offerData: Partial<Omit<Offer, 'id' | 'createdAt' | 'updatedAt'>>): Promise<Offer> {
    await withUserAuthorizedToEdit({});
    if ('adam' in offerData) validateAdam(offerData.adam);
    if ('extensionAdam' in offerData) validateAdam(offerData.extensionAdam);
    try {
        const updatedOffer = await prisma.offer.update({
            where: { id },
            data: offerData,
        });
        return updatedOffer;
    } catch (error) {
        console.error('Error updating offer:', error);
        throw new Error('Failed to update offer');
    }
}

export async function deleteOffer(id: string): Promise<void> {
    await withUserAuthorizedToEdit({});
    try {
        await prisma.offer.delete({
            where: { id },
        });
    } catch (error) {
        console.error('Error deleting offer:', error);
        throw new Error('Failed to delete offer');
    }
}
export type OfferSupersededBy = {
    oldId: Offer['id'];
    newId: Offer['id'];
}

export async function getOffer(id: string): Promise<OfferInZone | OfferSupersededBy | null> {
    try {
        const offer = await prisma.offer.findUnique({
            where: { id },
        });

        if (!offer) {
            return null;
        }

        // Signed offers (agreed or with ΑΔΑΜ) are permanent records and never
        // redirect. Pending offers redirect to their superseder — see
        // getSupersedingOffer for the exact semantics (period overlap matters).
        if (offer.cityId && !isSigned(offer)) {
            const cityOffers = await prisma.offer.findMany({
                where: { cityId: offer.cityId },
            });

            const superseder = getSupersedingOffer(offer, cityOffers);
            if (superseder) {
                return {
                    oldId: offer.id,
                    newId: superseder.id
                };
            }
        }

        const [offerInZone] = await inCityZones([offer]);
        return offerInZone;
    } catch (error) {
        console.error('Error fetching offer:', error);
        throw new Error('Failed to fetch offer');
    }
}

/**
 * ΑΔΑΜ of the currently in-effect signed contract per city, for cities that
 * have one. Public — ΑΔΑΜ identifiers are published on ΚΗΜΔΗΣ anyway. When
 * several contracts cover today, the most recently started one wins.
 */
export async function getActiveContractAdamByCity(): Promise<Record<string, string>> {
    const now = new Date();
    const adamByCity: Record<string, string> = {};
    // The oldest start comes first, so the newest one stays.
    for (const contract of await inCityZones(await getContracts())) {
        if (contract.cityId && contract.adam && getOfferState(contract, now) === 'active') {
            adamByCity[contract.cityId] = contract.adam;
        }
    }
    return adamByCity;
}

export async function getOffers(): Promise<OfferInZone[]> {
    await withUserAuthorizedToEdit({});
    try {
        return await inCityZones(await prisma.offer.findMany());
    } catch (error) {
        console.error('Error fetching offers:', error);
        throw new Error('Failed to fetch offers');
    }
}