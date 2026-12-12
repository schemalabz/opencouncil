/**
 * The price of the real use of a contract in a period: the meetings that the
 * period holds, at the prices of the offer. The progress report and the
 * contract tools of the MCP server both read these functions, so the amount on
 * a report is the amount that the tools give.
 */

import type { Offer } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { getCorrectnessPricing, getPhysicalPresencePricing } from './config';
import { chargedPresenceMs } from './calculations';

const HOUR_MS = 60 * 60 * 1000;

/** The Offer fields that the price of real use reads. */
export type UsagePricingOffer = Pick<
    Offer,
    | 'platformPrice'
    | 'ingestionPerHourPrice'
    | 'discountPercentage'
    | 'correctnessGuarantee'
    | 'version'
    | 'equipmentRentalPrice'
    | 'physicalPresenceHours'
>;

/** What the price of real use reads from a meeting. */
export interface UsageMeeting {
    dateTime: Date;
    /** Null for a meeting that has no transcript yet: it adds no hours. */
    durationMs: number | null;
    /** Physical presence is charged only for a meeting that had an operator. */
    operatorName: string | null;
}

export interface MeetingUsage {
    meetings: number;
    /** Hours of meetings, not rounded. */
    hours: number;
    /** Hours that physical presence is charged at. */
    operatorHours: number;
}

export interface UsagePricing {
    platformCost: number;
    ingestionCost: number;
    correctnessCost: number;
    equipmentRentalCost: number;
    physicalPresenceCost: number;
    subtotal: number;
    discount: number;
    total: number;
}

/**
 * The duration that physical presence at a meeting is charged at: zero
 * without an operator, and at least one hour when the offer has the minimum
 * charge.
 */
export function meetingPresenceChargeMs(
    meeting: Pick<UsageMeeting, 'durationMs' | 'operatorName'>,
    minimumCharge: boolean,
): number {
    return meeting.operatorName ? chargedPresenceMs(meeting.durationMs, minimumCharge) : 0;
}

export function measureUsage(
    meetings: Pick<UsageMeeting, 'durationMs' | 'operatorName'>[],
    presenceMinimumCharge: boolean,
): MeetingUsage {
    return {
        meetings: meetings.length,
        hours: meetings.reduce((sum, m) => sum + (m.durationMs || 0), 0) / HOUR_MS,
        operatorHours: meetings.reduce((sum, m) => sum + meetingPresenceChargeMs(m, presenceMinimumCharge), 0) / HOUR_MS,
    };
}

/**
 * The use of each calendar month that has a meeting, keyed `yyyy-MM`. The
 * month of a meeting is the month of its day in `timeZone`.
 */
export function measureUsageByMonth(
    meetings: UsageMeeting[],
    timeZone: string,
    presenceMinimumCharge: boolean,
): Map<string, MeetingUsage> {
    const byMonth = new Map<string, UsageMeeting[]>();
    for (const meeting of meetings) {
        const month = formatInTimeZone(meeting.dateTime, timeZone, 'yyyy-MM');
        byMonth.set(month, [...(byMonth.get(month) ?? []), meeting]);
    }
    return new Map([...byMonth].map(([month, ofMonth]) => [month, measureUsage(ofMonth, presenceMinimumCharge)]));
}

/**
 * The amount for `months` months of the fixed monthly prices plus the use.
 * With `months` zero it is the amount of the use alone.
 */
export function calculateUsagePricing(offer: UsagePricingOffer, months: number, usage: MeetingUsage): UsagePricing {
    const offerVersion = offer.version || 1;

    const platformCost = offer.platformPrice * months;
    const ingestionCost = offer.ingestionPerHourPrice * usage.hours;

    let correctnessCost = 0;
    if (offer.correctnessGuarantee) {
        const correctnessPricing = getCorrectnessPricing(offerVersion);
        correctnessCost = correctnessPricing.pricePerUnit * (
            correctnessPricing.unit === 'hour' ? usage.hours :
            correctnessPricing.unit === 'meeting' ? usage.meetings : 0
        );
    }

    const equipmentRentalCost = (offer.equipmentRentalPrice ?? 0) * months;

    // Physical presence: billed on the hours actually covered by an operator,
    // for contracts that include physical presence.
    const physicalPresenceCost = (offer.physicalPresenceHours ?? 0) > 0
        ? usage.operatorHours * getPhysicalPresencePricing(offerVersion).pricePerHour
        : 0;

    const subtotal = platformCost + ingestionCost + correctnessCost + equipmentRentalCost + physicalPresenceCost;
    const discount = subtotal * (offer.discountPercentage / 100);
    const total = subtotal - discount;

    return { platformCost, ingestionCost, correctnessCost, equipmentRentalCost, physicalPresenceCost, subtotal, discount, total };
}
