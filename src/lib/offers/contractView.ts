import type { Contract, ContractCity } from '@/lib/db/contracts';
import type { OfferTerms } from '@/lib/db/offerTerms';
import { calculateOfferTotals } from '@/lib/pricing/calculations';
import { getCorrectnessPricing, getPhysicalPresencePricing } from '@/lib/pricing/config';
import {
    calculateUsagePricing,
    measureUsage,
    measureUsageByMonth,
    type MeetingUsage,
    type UsageMeeting,
    type UsagePricing,
} from '@/lib/pricing/usage';
import { dayBounds } from '@/lib/dates/dayBounds';
import { DEFAULT_TIMEZONE, localCalendarDate } from '@/lib/formatters/time';
import { monthsBetween } from '@/lib/utils';
import { offerHasPhysicalPresence, offerHasPresenceMinimumCharge } from './display';
import { getOfferState, getSupersedingOffer, isSigned } from './state';

/**
 * A contract and its real use, as the contract tools of the MCP server give
 * them to a finance program. Amounts are in EUR without VAT.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The zone that holds the days of an offer: the zone of its city. An offer
 * with no city on the site reads in DEFAULT_TIMEZONE, the zone of the
 * administrators who save such offers with the offer form.
 */
export function offerTimeZone(city: Pick<ContractCity, 'timezone'> | undefined): string {
    return city?.timezone ?? DEFAULT_TIMEZONE;
}

function usageView(usage: MeetingUsage) {
    return { meetings: usage.meetings, hours: round3(usage.hours), operatorHours: round3(usage.operatorHours) };
}

function amountView(pricing: UsagePricing) {
    return {
        platform: round2(pricing.platformCost),
        meetingHours: round2(pricing.ingestionCost),
        correctness: round2(pricing.correctnessCost),
        equipmentRental: round2(pricing.equipmentRentalCost),
        physicalPresence: round2(pricing.physicalPresenceCost),
        subtotal: round2(pricing.subtotal),
        discount: round2(pricing.discount),
        total: round2(pricing.total),
    };
}

export function describeContract(contract: Contract, city: ContractCity | undefined, now: Date = new Date()) {
    const timeZone = offerTimeZone(city);
    const version = contract.version || 1;
    const totals = calculateOfferTotals(contract);
    const correctness = contract.correctnessGuarantee ? getCorrectnessPricing(version) : null;
    const presence = offerHasPhysicalPresence(contract);

    return {
        id: contract.id,
        cityId: contract.cityId,
        city: city?.name_municipality ?? null,
        type: contract.type,
        state: getOfferState(contract, now),
        agreed: contract.agreed,
        adam: contract.adam || null,
        extensionAdam: contract.extensionAdam || null,
        startDate: localCalendarDate(contract.startDate, timeZone),
        endDate: localCalendarDate(contract.endDate, timeZone),
        extendedUntil: contract.extendedUntil && localCalendarDate(contract.extendedUntil, timeZone),
        prices: {
            platformPerMonth: contract.platformPrice,
            perMeetingHour: contract.ingestionPerHourPrice,
            correctness: correctness && { price: correctness.pricePerUnit, per: correctness.unit },
            equipmentRentalPerMonth: contract.equipmentRentalPrice || null,
            physicalPresencePerHour: presence ? getPhysicalPresencePricing(version).pricePerHour : null,
            physicalPresenceMinimumCharge: offerHasPresenceMinimumCharge(contract),
            discountPercentage: contract.discountPercentage,
        },
        ceiling: {
            months: totals.months,
            hours: contract.hoursToIngest,
            operatorHours: contract.physicalPresenceHours ?? 0,
            ...amountView({
                platformCost: totals.platformTotal,
                ingestionCost: totals.ingestionTotal,
                correctnessCost: totals.correctnessGuaranteeCost,
                equipmentRentalCost: totals.equipmentRentalTotal,
                physicalPresenceCost: totals.physicalPresenceTotal,
                subtotal: totals.subtotal,
                discount: totals.discount,
                total: totals.total,
            }),
        },
    };
}

/**
 * An offer, signed or not, as the offer tools of the MCP server give it: the
 * view of a contract, plus the terms that only an offer letter states.
 * `cityOffers` are the offers of the same city: they decide whether a pending
 * offer is superseded, as on the admin page.
 */
export function describeOffer(
    offer: OfferTerms,
    city: ContractCity | undefined,
    cityOffers: OfferTerms[],
    baseUrl: string,
    now: Date = new Date(),
) {
    const superseder = offer.cityId ? getSupersedingOffer(offer, cityOffers) : null;
    return {
        ...describeContract(offer, city, now),
        state: superseder ? 'superseded' as const : getOfferState(offer, now),
        supersededBy: superseder?.id ?? null,
        signed: isSigned(offer),
        recipientName: offer.recipientName,
        pricingVersion: offer.version || 1,
        correctnessGuarantee: offer.correctnessGuarantee,
        hoursToGuarantee: offer.hoursToGuarantee,
        meetingsToGuarantee: offer.meetingsToIngest,
        equipmentRentalName: offer.equipmentRentalName,
        equipmentRentalDescription: offer.equipmentRentalDescription,
        url: `${baseUrl}/offer-letter/${offer.id}`,
    };
}

/** The period of the contract, without its extension, as two calendar days in the zone of its city. */
export function contractPeriod(contract: Contract, city: ContractCity): { from: string; to: string } {
    return {
        from: localCalendarDate(contract.startDate, city.timezone),
        to: localCalendarDate(contract.endDate, city.timezone),
    };
}

/**
 * The real use of a contract in a period of calendar days, and the amount it
 * comes to. `amount` is what the progress report of the same period states:
 * both count the months of the period with `monthsBetween` over its UTC days.
 *
 * The caller finds the contract of the period with `findReportContract`, as the
 * report does. That match refuses a period with days outside the contract, or
 * with days of a second signed contract, and this function does not check it.
 */
export function describeContractUsage(
    contract: Contract,
    city: ContractCity,
    period: { from: string; to: string },
    meetings: UsageMeeting[],
) {
    const minimumCharge = offerHasPresenceMinimumCharge(contract);
    const months = monthsBetween(dayBounds(period.from, 'UTC').start, dayBounds(period.to, 'UTC').end);
    const usage = measureUsage(meetings, minimumCharge);

    return {
        contractId: contract.id,
        cityId: city.id,
        adam: contract.adam || null,
        period: { ...period, months },
        usage: usageView(usage),
        amount: amountView(calculateUsagePricing(contract, months, usage)),
        byMonth: [...measureUsageByMonth(meetings, city.timezone, minimumCharge)]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, ofMonth]) => ({
                month,
                ...usageView(ofMonth),
                // The use alone: no month of the fixed prices.
                usageAmount: round2(calculateUsagePricing(contract, 0, ofMonth).total),
            })),
    };
}
