import { Offer } from '@prisma/client';
import { dayBefore } from '@/lib/dates/dayBounds';
import { localCalendarDate } from '@/lib/formatters/time';
import { calculateOfferTotals } from '@/lib/pricing';
import { monthsBetween } from '@/lib/utils';

/** An offer with the zone of its city (`offerTimeZone`), which its days are read in. */
export type OfferInZone = Offer & { timeZone: string };

export type OfferState = 'pending' | 'active' | 'upcoming' | 'expired';

/** Display-level state: 'superseded' marks a dead pending proposal. */
export type OfferDisplayState = OfferState | 'superseded';

/** True iff the offer has been signed or unofficially agreed. */
export function isSigned(offer: Pick<Offer, 'agreed' | 'adam'>): boolean {
    return offer.agreed || !!offer.adam;
}

/**
 * The last day the contract is in effect: the extension date when the
 * contract has an extension, else `endDate`. An extension date that is not
 * after `endDate` has no effect. Lifecycle and overlap use this
 * date. Prices and totals use `endDate`, because an extension adds no charge.
 */
export function effectiveEndDate(offer: Pick<Offer, 'endDate' | 'extendedUntil'>): Date {
    return offer.extendedUntil && offer.extendedUntil > offer.endDate
        ? offer.extendedUntil
        : offer.endDate;
}

/**
 * Lifecycle state of an offer relative to `now`.
 * - pending:  not signed, regardless of dates
 * - upcoming: signed, startDate in the future
 * - active:   signed, now in [start, effective end]
 * - expired:  signed, effective end date in the past
 *
 * The first and the last day are whole calendar days in the zone of the city.
 */
export function getOfferState(
    offer: Pick<OfferInZone, 'agreed' | 'adam' | 'startDate' | 'endDate' | 'extendedUntil' | 'timeZone'>,
    now: Date = new Date(),
): OfferState {
    if (!isSigned(offer)) return 'pending';
    const today = localCalendarDate(now, offer.timeZone);
    if (today < localCalendarDate(offer.startDate, offer.timeZone)) return 'upcoming';
    if (today > localCalendarDate(effectiveEndDate(offer), offer.timeZone)) return 'expired';
    return 'active';
}

/** The days that a report can charge to a contract, in the zone of its city. */
export interface ContractDays {
    startDay: string;
    /** The last day of the term, or of the extension when it runs longer. */
    lastDay: string;
}

/**
 * The signed offers of one city, each with its own days, in the order given.
 * An offer that is not signed is left out: nobody owes money for it.
 *
 * A renewal can start while an extension of the old contract still runs, and
 * those days belong to the renewal. The extension therefore ends on the day
 * before another contract has a day of its own term, but never before the
 * `endDate` of its contract. Two contracts can still share days of their terms.
 */
export function getReportContracts<T extends Pick<Offer, 'agreed' | 'adam' | 'startDate' | 'endDate' | 'extendedUntil'>>(
    cityOffers: T[],
    timeZone: string,
): (ContractDays & { offer: T })[] {
    const contracts = cityOffers.filter(isSigned).map(offer => ({
        offer,
        startDay: localCalendarDate(offer.startDate, timeZone),
        endDay: localCalendarDate(offer.endDate, timeZone),
    }));
    return contracts.map(({ offer, startDay, endDay }) => {
        const lastDays = contracts
            .filter(other => other.endDay > endDay)
            .map(other => other.startDay > endDay ? dayBefore(other.startDay) : endDay);
        const [lastDay] = [localCalendarDate(effectiveEndDate(offer), timeZone), ...lastDays].sort();
        return { offer, startDay, lastDay };
    });
}

export type ReportContractMatch<T> =
    | { contract: T; problem?: undefined }
    | { contract?: undefined; problem: 'reportCityNoContract' | 'reportPeriodNoContract' | 'reportPeriodSeveralContracts' };

/**
 * The contract that a progress report is about: the one that covers every day
 * of the report period, when no other contract has a day in it. The report
 * states the prices and the ΑΔΑΜ of one contract, so a period with days of two
 * contracts has no answer. A city without contracts has no answer for any
 * period. The date on which someone makes the report has no effect.
 *
 * The contracts come from `getReportContracts`. The report form, the report API
 * and the MCP tool `get_contract_usage` use this function.
 */
export function findReportContract<T extends ContractDays>(contracts: T[], period: { from: string; to: string }): ReportContractMatch<T> {
    if (contracts.length === 0) return { problem: 'reportCityNoContract' };
    const [contract, ...others] = contracts.filter(c => c.startDay <= period.to && period.from <= c.lastDay);
    if (others.length > 0) return { problem: 'reportPeriodSeveralContracts' };
    if (!contract || period.from < contract.startDay || contract.lastDay < period.to) return { problem: 'reportPeriodNoContract' };
    return { contract };
}

/** The fields of an offer that decide which offer supersedes which. */
export type OfferLifecycleFields = Pick<
    Offer,
    'id' | 'createdAt' | 'agreed' | 'adam' | 'startDate' | 'endDate' | 'extendedUntil'
>;

type OfferPeriodFields = Pick<Offer, 'startDate' | 'endDate' | 'extendedUntil'>;

/** True iff the two offers' coverage periods overlap. */
export function periodsOverlap(a: OfferPeriodFields, b: OfferPeriodFields): boolean {
    return a.startDate <= effectiveEndDate(b) && effectiveEndDate(a) >= b.startDate;
}

/**
 * The signed offer that supersedes this pending one, if any: a signed offer
 * for the same city whose period overlaps means the negotiation for that
 * period is over — one of the proposals got signed, the rest are history.
 * Returns the most recently created such offer.
 */
export function getSupersedingSignedOffer<T extends OfferLifecycleFields>(
    offer: T,
    cityOffers: T[]
): T | null {
    if (isSigned(offer)) return null;
    const superseders = cityOffers
        .filter((s) => s.id !== offer.id && isSigned(s) && periodsOverlap(offer, s))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return superseders[0] ?? null;
}

/**
 * The offer that supersedes this one, if any. Signed offers are permanent
 * records and are never superseded. A pending offer is superseded by, in
 * order of precedence:
 *   1. a signed offer covering an overlapping period (the negotiation for
 *      that period is over), or
 *   2. a newer pending offer covering an overlapping period (draft
 *      iteration for the same term).
 * Pending offers for non-overlapping periods (e.g. a renewal for a future
 * term vs. a draft for the current one) never supersede each other.
 *
 * This single definition drives the public offer-letter redirect, the admin
 * "Superseded" badges, the renewal chips, and the pipeline stat — keep them
 * consistent by never special-casing one of them.
 */
export function getSupersedingOffer<T extends OfferLifecycleFields>(offer: T, cityOffers: T[]): T | null {
    if (isSigned(offer)) return null;
    const signedSuperseder = getSupersedingSignedOffer(offer, cityOffers);
    if (signedSuperseder) return signedSuperseder;
    const newerPendingOverlapping = cityOffers
        .filter(
            (o) =>
                o.id !== offer.id &&
                !isSigned(o) &&
                o.createdAt > offer.createdAt &&
                periodsOverlap(offer, o)
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return newerPendingOverlapping[0] ?? null;
}

/** A pending offer is superseded (dead) when any superseder exists. */
export function isSupersededPending(offer: Offer, cityOffers: Offer[]): boolean {
    return getSupersedingOffer(offer, cityOffers) !== null;
}

/** Display state: pending offers overlapped by a signed sibling show as superseded. */
export function getDisplayState(
    offer: OfferInZone,
    cityOffers: Offer[],
    now: Date = new Date()
): OfferDisplayState {
    if (isSupersededPending(offer, cityOffers)) return 'superseded';
    return getOfferState(offer, now);
}

export type CityCategory = 'active' | 'upcoming' | 'expired' | 'prospects';

export type CityGroup = {
    cityId: string;
    offers: OfferInZone[];           // all offers for this city, sorted by createdAt desc
    primaryOffer: OfferInZone;       // the offer that determines the category
    pendingRenewals: OfferInZone[];  // pending offers (excluding primary if pending) — for active/expired buckets
};

export type CategorizedOffers = {
    active: CityGroup[];
    upcoming: CityGroup[];
    expired: CityGroup[];
    prospects: CityGroup[];
    noCity: OfferInZone[];
};

/**
 * Categorize offers by city into the four lifecycle buckets.
 * A city's bucket is determined by the *best* state of any of its offers,
 * with priority: active > upcoming > expired > pending.
 */
export function categorizeCities(
    offers: OfferInZone[],
    now: Date = new Date()
): CategorizedOffers {
    const byCity = new Map<string, OfferInZone[]>();
    const noCity: OfferInZone[] = [];

    for (const offer of offers) {
        if (!offer.cityId) {
            noCity.push(offer);
            continue;
        }
        const list = byCity.get(offer.cityId) ?? [];
        list.push(offer);
        byCity.set(offer.cityId, list);
    }

    const result: CategorizedOffers = {
        active: [],
        upcoming: [],
        expired: [],
        prospects: [],
        noCity,
    };

    for (const [cityId, cityOffers] of byCity) {
        const sorted = [...cityOffers].sort(
            (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
        );

        const states = sorted.map((o) => ({ offer: o, state: getOfferState(o, now) }));

        // Priority: active > upcoming > expired > pending
        const active = states.find((s) => s.state === 'active');
        const upcoming = states.find((s) => s.state === 'upcoming');
        const expired = states.find((s) => s.state === 'expired');
        const pending = states.find((s) => s.state === 'pending');

        let category: CityCategory;
        let primaryOffer: OfferInZone;
        if (active) {
            category = 'active';
            primaryOffer = active.offer;
        } else if (upcoming) {
            category = 'upcoming';
            primaryOffer = upcoming.offer;
        } else if (expired) {
            category = 'expired';
            primaryOffer = expired.offer;
        } else if (pending) {
            category = 'prospects';
            // most-recent pending wins
            primaryOffer = pending.offer;
        } else {
            continue; // unreachable: every offer falls in one of the buckets
        }

        // Live proposals only — pending offers whose period is already covered
        // by a signed offer are superseded, not renewals.
        const pendingRenewals = sorted.filter(
            (o) =>
                o.id !== primaryOffer.id &&
                getOfferState(o, now) === 'pending' &&
                !isSupersededPending(o, sorted)
        );

        const group: CityGroup = {
            cityId,
            offers: sorted,
            primaryOffer,
            pendingRenewals,
        };

        result[category].push(group);
    }

    // Sort each section
    result.active.sort(
        (a, b) => effectiveEndDate(a.primaryOffer).getTime() - effectiveEndDate(b.primaryOffer).getTime()
    );
    result.upcoming.sort(
        (a, b) => a.primaryOffer.startDate.getTime() - b.primaryOffer.startDate.getTime()
    );
    result.expired.sort(
        (a, b) => effectiveEndDate(b.primaryOffer).getTime() - effectiveEndDate(a.primaryOffer).getTime()
    );
    result.prospects.sort(
        (a, b) => b.primaryOffer.createdAt.getTime() - a.primaryOffer.createdAt.getTime()
    );

    return result;
}

/**
 * Annualized revenue for a single offer:
 *   total / monthsInEffect × 12
 * An extension adds months but no revenue, so it lowers the yearly rate.
 * Returns 0 for zero-month or zero-total contracts.
 */
export function annualizeOffer(offer: OfferInZone): number {
    const months = monthsBetween(offer.startDate, effectiveEndDate(offer));
    if (months === 0) return 0;
    const { total } = calculateOfferTotals(offer);
    return (total / months) * 12;
}

/** Sum of annualized revenue across the given offers. */
export function calculateARR(offers: OfferInZone[]): number {
    return offers.reduce((sum, offer) => sum + annualizeOffer(offer), 0);
}

/** Sum of total contract value across the given offers. */
export function calculateTotalValue(offers: OfferInZone[]): number {
    return offers.reduce((sum, offer) => sum + calculateOfferTotals(offer).total, 0);
}

/**
 * Live pending proposals across all cities: not signed, and not superseded by
 * a signed offer covering the same period. Offers without a city can't be
 * superseded (no siblings to compare against).
 */
export function getLivePendingOffers<T extends Offer>(offers: T[]): T[] {
    const byCity = new Map<string, Offer[]>();
    for (const o of offers) {
        if (!o.cityId) continue;
        const list = byCity.get(o.cityId) ?? [];
        list.push(o);
        byCity.set(o.cityId, list);
    }
    return offers.filter(
        (o) =>
            !isSigned(o) &&
            (!o.cityId || !isSupersededPending(o, byCity.get(o.cityId) ?? []))
    );
}
