/**
 * OpenCouncil Pricing Calculations
 * 
 * All pricing calculation functions that use the centralized pricing configuration.
 * These functions should be used for offers, pricing displays, and estimates.
 */

import { Offer } from '@prisma/client';
import {
    getPlatformPricingTier,
    getCorrectnessPricing,
    getPhysicalPresencePricing,
    getPaymentSchedule,
    SESSION_PROCESSING,
    PHYSICAL_PRESENCE_MINIMUM_CHARGE_HOURS,
    PRICING_CONSTANTS,
    CURRENT_OFFER_VERSION
} from './config';
import { monthsBetween } from '../utils';
import { dayBounds, shiftDay } from '@/lib/dates/dayBounds';
import { localCalendarDate } from '@/lib/formatters/time';

/**
 * The Offer fields pricing actually reads — callers with form values (not a
 * persisted Offer) can satisfy this without casting. `timeZone` is the zone of
 * the city (`offerTimeZone`): it decides the days of the payment plan.
 */
export type OfferPricingInput = Pick<
    Offer,
    | 'startDate'
    | 'endDate'
    | 'platformPrice'
    | 'ingestionPerHourPrice'
    | 'hoursToIngest'
    | 'discountPercentage'
    | 'correctnessGuarantee'
    | 'version'
    | 'hoursToGuarantee'
    | 'meetingsToIngest'
    | 'equipmentRentalPrice'
    | 'physicalPresenceHours'
> & { timeZone: string };

export interface OfferTotals {
    months: number;
    platformTotal: number;
    ingestionTotal: number;
    equipmentRentalTotal: number;
    physicalPresenceTotal: number;
    subtotal: number;
    discount: number;
    total: number;
    hoursToGuarantee: number;
    correctnessGuaranteeCost: number;
    paymentPlan: { dueDate: Date; amount: number }[];
}

export interface PricingEstimate {
    yearlyPlatformCost: number;
    yearlySessionCost: number;
    yearlyCorrectnessCost: number;
    totalYearlyCost: number;
}

/**
 * Calculate comprehensive offer totals including payment plan
 */
export function calculateOfferTotals(offer: OfferPricingInput): OfferTotals {
    const months = monthsBetween(offer.startDate, offer.endDate);
    const offerVersion = offer.version || 1; // Default to version 1 for legacy offers
    const platformTotal = offer.platformPrice * months;
    const ingestionTotal = offer.ingestionPerHourPrice * offer.hoursToIngest;

    // Calculate equipment rental cost
    const equipmentRentalTotal = (offer.equipmentRentalPrice || 0) * months;

    // Calculate physical presence cost
    const physicalPresenceTotal = (offer.physicalPresenceHours || 0) * getPhysicalPresencePricing(offerVersion).pricePerHour;

    // Calculate correctness guarantee cost based on version
    let correctnessGuaranteeCost = 0;
    let hoursToGuarantee = 0;

    if (offer.correctnessGuarantee) {
        const correctnessPricing = getCorrectnessPricing(offerVersion);

        if (correctnessPricing.unit === 'hour') {
            hoursToGuarantee = offer.hoursToGuarantee || 0;
            correctnessGuaranteeCost = hoursToGuarantee * correctnessPricing.pricePerUnit;
        } else {
            // Legacy version 1 - price per meeting
            const meetingsToIngest = offer.meetingsToIngest || 0;
            correctnessGuaranteeCost = meetingsToIngest * correctnessPricing.pricePerUnit;
            hoursToGuarantee = meetingsToIngest; // For display purposes
        }
    }

    const subtotal = platformTotal + ingestionTotal + equipmentRentalTotal + physicalPresenceTotal + correctnessGuaranteeCost;
    const discount = subtotal * (offer.discountPercentage / 100);
    const total = subtotal - discount;

    // Calculate payment plan
    const paymentPlan = calculatePaymentPlan(offer, total, paymentCount(months, offerVersion));

    return {
        months,
        platformTotal,
        ingestionTotal,
        equipmentRentalTotal,
        physicalPresenceTotal,
        subtotal,
        discount,
        total,
        hoursToGuarantee,
        correctnessGuaranteeCost,
        paymentPlan
    };
}

/**
 * The duration that physical presence at one meeting is charged at. With the
 * minimum charge, a meeting shorter than the minimum is charged as the minimum.
 * A meeting without a known duration is not charged.
 */
export function chargedPresenceMs(durationMs: number | null, minimumCharge: boolean): number {
    if (!durationMs) return 0;
    return minimumCharge
        ? Math.max(durationMs, PHYSICAL_PRESENCE_MINIMUM_CHARGE_HOURS * 60 * 60 * 1000)
        : durationMs;
}

/**
 * Number of payments of an offer: two for the 'halves' schedule. For the
 * 'quarterly' schedule, one per three months of the contract, rounded up, so
 * that no payment covers more than three months.
 */
export function paymentCount(months: number, version: number): number {
    if (getPaymentSchedule(version) === 'halves') return PRICING_CONSTANTS.paymentSplits;
    return Math.max(1, Math.ceil(months / PRICING_CONSTANTS.paymentQuarterMonths));
}

/**
 * Calculate the payment plan. The contract period is split into `payments`
 * equal periods. Each payment is due on the last Friday that is at least
 * `paymentBufferDays` before the end of its period. The amounts are equal to
 * the cent, and the last payment takes the remainder, so that they add up to
 * the total. A due date is a calendar day in `timeZone`, given as its midnight.
 */
function calculatePaymentPlan(
    { startDate, endDate, timeZone }: Pick<OfferPricingInput, 'startDate' | 'endDate' | 'timeZone'>,
    totalAmount: number,
    payments: number,
): { dueDate: Date; amount: number }[] {
    const start = new Date(startDate).getTime();
    const end = new Date(endDate).getTime();
    const amount = Math.round((totalAmount / payments) * 100) / 100;

    return Array.from({ length: payments }, (_, i) => {
        const isLast = i === payments - 1;
        const periodEnd = new Date(isLast ? end : start + ((end - start) * (i + 1)) / payments);
        let dueDay = shiftDay(localCalendarDate(periodEnd, timeZone), -PRICING_CONSTANTS.paymentBufferDays);
        while (new Date(dueDay).getUTCDay() !== 5) { // 5 = Friday; a date without a time is read in UTC
            dueDay = shiftDay(dueDay, -1);
        }

        return {
            dueDate: dayBounds(dueDay, timeZone).start,
            amount: isLast ? Math.round((totalAmount - amount * (payments - 1)) * 100) / 100 : amount,
        };
    });
}

/**
 * Estimate yearly pricing based on parameters
 */
export function estimateYearlyPricing(
    population: number,
    councilMeetingsPerYear: number,
    averageHoursPerMeeting: number,
    includeCorrectnessGuarantee: boolean = false
): PricingEstimate {
    const platformTier = getPlatformPricingTier(population);
    const yearlyPlatformCost = platformTier.monthlyPrice * 12;

    const totalYearlyHours = councilMeetingsPerYear * averageHoursPerMeeting;
    const yearlySessionCost = totalYearlyHours * SESSION_PROCESSING.pricePerHour;

    let yearlyCorrectnessCost = 0;
    if (includeCorrectnessGuarantee) {
        const currentCorrectnessPricing = getCorrectnessPricing(CURRENT_OFFER_VERSION);
        if (currentCorrectnessPricing.unit === 'hour') {
            yearlyCorrectnessCost = totalYearlyHours * currentCorrectnessPricing.pricePerUnit;
        } else {
            // Legacy support for meeting-based pricing
            yearlyCorrectnessCost = councilMeetingsPerYear * currentCorrectnessPricing.pricePerUnit;
        }
    }

    const totalYearlyCost = yearlyPlatformCost + yearlySessionCost + yearlyCorrectnessCost;

    return {
        yearlyPlatformCost,
        yearlySessionCost,
        yearlyCorrectnessCost,
        totalYearlyCost
    };
}

/**
 * Get platform monthly price for a given population
 */
export function getPlatformMonthlyPrice(population: number): number {
    return getPlatformPricingTier(population).monthlyPrice;
}

/**
 * Get current session processing price per hour
 */
export function getSessionProcessingPrice(): number {
    return SESSION_PROCESSING.pricePerHour;
}

/**
 * Get current correctness guarantee price info
 */
export function getCurrentCorrectnessGuaranteePrice(): { price: number; unit: string; description: string } {
    const pricing = getCorrectnessPricing(CURRENT_OFFER_VERSION);
    return {
        price: pricing.pricePerUnit,
        unit: pricing.unit,
        description: pricing.description
    };
}

/**
 * Get combined session processing and correctness guarantee price per hour
 * This represents the default offering which includes human transcription correction
 */
export function getCombinedProcessingPrice(): {
    pricePerHour: number;
    sessionPrice: number;
    correctnessPrice: number;
    label: string;
    description: string;
} {
    const sessionPrice = SESSION_PROCESSING.pricePerHour;
    const correctnessPrice = getCorrectnessPricing(CURRENT_OFFER_VERSION).pricePerUnit;

    return {
        pricePerHour: sessionPrice + correctnessPrice,
        sessionPrice,
        correctnessPrice,
        label: "Εισαγωγή συνεδρίασης",
        description: "Συμπεριλαμβάνει ψηφιοποίηση και διόρθωση απομαγνητοφώνησης από άνθρωπο"
    };
} 