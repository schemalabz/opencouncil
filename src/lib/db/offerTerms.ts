import "server-only";
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db/prisma';
import { contractSelect } from '@/lib/db/contracts';

/**
 * The terms of an offer, signed or not: the fields of a contract, plus the
 * name of the recipient (the municipality) and the text of the equipment.
 * The contact details of the people on an offer are not among them, so a
 * reader of the terms never gets them.
 */
const offerTermsSelect = {
    ...contractSelect,
    recipientName: true,
    equipmentRentalDescription: true,
} satisfies Prisma.OfferSelect;

export type OfferTerms = Prisma.OfferGetPayload<{ select: typeof offerTermsSelect }>;

const offerOrder = [{ startDate: 'asc' }, { id: 'asc' }] satisfies Prisma.OfferOrderByWithRelationInput[];

/** Every offer, or every offer of one city, oldest period first. */
export async function getOfferTermsList(cityId?: string): Promise<OfferTerms[]> {
    return prisma.offer.findMany({ where: cityId ? { cityId } : {}, select: offerTermsSelect, orderBy: offerOrder });
}

export async function getOfferTerms(id: string): Promise<OfferTerms | null> {
    return prisma.offer.findUnique({ where: { id }, select: offerTermsSelect });
}

/** The caller authorizes and validates: these two only write. */
export async function createOfferDirect(data: Prisma.OfferUncheckedCreateInput): Promise<OfferTerms> {
    return prisma.offer.create({ data, select: offerTermsSelect });
}

export async function updateOfferDirect(id: string, data: Prisma.OfferUncheckedUpdateInput): Promise<OfferTerms> {
    return prisma.offer.update({ where: { id }, data, select: offerTermsSelect });
}

const responderSelect = { name: true, email: true, phone: true } satisfies Prisma.UserSelect;

export type OfferResponder = Prisma.UserGetPayload<{ select: typeof responderSelect }>;

/** The account whose details a new offer names as its contact, as the offer form does. */
export async function getOfferResponder(userId: string): Promise<OfferResponder | null> {
    return prisma.user.findUnique({ where: { id: userId }, select: responderSelect });
}
