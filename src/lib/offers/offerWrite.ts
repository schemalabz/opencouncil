import type { OfferTerms } from '@/lib/db/offerTerms';
import { dayBounds } from '@/lib/dates/dayBounds';
import { CURRENT_OFFER_VERSION, getCorrectnessPricing } from '@/lib/pricing/config';

/**
 * The terms that a caller may set on an offer. A field that is absent keeps
 * its stored value on an update, or takes its default on a new offer. `null`
 * removes an optional term. Days are calendar days, `YYYY-MM-DD`.
 */
export type OfferTermsInput = {
    cityId?: string | null;
    recipientName?: string;
    type?: string;
    startDate?: string;
    endDate?: string;
    platformPrice?: number;
    ingestionPerHourPrice?: number;
    hoursToIngest?: number;
    discountPercentage?: number;
    correctnessGuarantee?: boolean;
    hoursToGuarantee?: number;
    equipmentRentalPrice?: number | null;
    equipmentRentalName?: string | null;
    equipmentRentalDescription?: string | null;
    physicalPresenceHours?: number | null;
    physicalPresenceMinimumCharge?: boolean;
    agreed?: boolean;
    adam?: string | null;
    extendedUntil?: string | null;
    extensionAdam?: string | null;
};

/** The stored terms that a write may change. */
export type OfferTermsData = Omit<OfferTerms, 'id' | 'createdAt'>;

export class OfferTermsError extends Error {}

const NEW_OFFER_DEFAULTS = {
    type: 'pilot',
    version: CURRENT_OFFER_VERSION,
    discountPercentage: 0,
    meetingsToIngest: null,
    hoursToGuarantee: null,
    cityId: null,
    correctnessGuarantee: false,
    equipmentRentalPrice: null,
    equipmentRentalName: null,
    equipmentRentalDescription: null,
    physicalPresenceHours: null,
    physicalPresenceMinimumCharge: false,
    agreed: false,
    adam: null,
    extendedUntil: null,
    extensionAdam: null,
} satisfies Partial<OfferTermsData>;

const REQUIRED_ON_CREATE = [
    'recipientName', 'startDate', 'endDate', 'platformPrice', 'ingestionPerHourPrice', 'hoursToIngest',
] as const satisfies readonly (keyof OfferTermsInput)[];

/**
 * A stored date of an offer is the first instant of its day in the zone of
 * the city, as the offer form of an administrator in that zone saves it.
 */
function dayStart(day: string, timeZone: string): Date {
    return dayBounds(day, timeZone).start;
}

function sameValue(a: unknown, b: unknown): boolean {
    return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
}

/**
 * The terms of an offer after a write: the stored terms (`current`, or the
 * defaults of a new offer) with the input over them. It applies the rules of
 * the offer form, and refuses terms that contradict each other. A rule
 * between two terms applies only when the input sets one of them, so a write
 * to another term of an old offer passes.
 *
 * `timeZone` is the zone of the city of the offer after the write.
 */
export function resolveOfferTerms(
    current: OfferTermsData | null,
    input: OfferTermsInput,
    timeZone: string,
): OfferTermsData {
    const sets = (...keys: (keyof OfferTermsInput)[]) => keys.some(key => input[key] !== undefined);

    if (!current) {
        const missing = REQUIRED_ON_CREATE.filter(key => input[key] === undefined);
        if (missing.length > 0) throw new OfferTermsError(`A new offer needs ${missing.join(', ')}.`);
    }
    const base: Partial<OfferTermsData> = current ?? NEW_OFFER_DEFAULTS;
    const pick = <K extends keyof OfferTermsData & keyof OfferTermsInput>(key: K) =>
        (input[key] !== undefined ? input[key] : base[key]) as OfferTermsData[K];

    const version = current ? current.version : CURRENT_OFFER_VERSION;
    const startDate = input.startDate !== undefined ? dayStart(input.startDate, timeZone) : base.startDate!;
    const endDate = input.endDate !== undefined ? dayStart(input.endDate, timeZone) : base.endDate!;
    const extendedUntil = input.extendedUntil === undefined
        ? base.extendedUntil ?? null
        : input.extendedUntil === null ? null : dayStart(input.extendedUntil, timeZone);

    if (sets('startDate', 'endDate') && endDate < startDate) {
        throw new OfferTermsError('The offer ends before it starts.');
    }
    if (sets('endDate', 'extendedUntil') && extendedUntil && extendedUntil <= endDate) {
        throw new OfferTermsError('extendedUntil must be after endDate: an extension that ends earlier has no effect.');
    }

    const hoursToIngest = pick('hoursToIngest');
    const correctnessGuarantee = pick('correctnessGuarantee');
    let hoursToGuarantee = base.hoursToGuarantee ?? null;
    if (getCorrectnessPricing(version || 1).unit === 'hour') {
        if (input.hoursToGuarantee !== undefined && !correctnessGuarantee) {
            throw new OfferTermsError('hoursToGuarantee needs correctnessGuarantee: true.');
        }
        // An update that does not name the review leaves it as it is stored.
        if (!current || sets('correctnessGuarantee', 'hoursToGuarantee')) {
            // The form keeps the guaranteed hours only while the guarantee is on.
            hoursToGuarantee = correctnessGuarantee
                ? input.hoursToGuarantee ?? hoursToGuarantee ?? hoursToIngest
                : null;
        }
        if (sets('hoursToIngest', 'hoursToGuarantee', 'correctnessGuarantee')
            && correctnessGuarantee && hoursToGuarantee !== null && hoursToGuarantee > hoursToIngest) {
            throw new OfferTermsError(
                `hoursToGuarantee (${hoursToGuarantee}) is above hoursToIngest (${hoursToIngest}).`);
        }
    } else if (sets('correctnessGuarantee', 'hoursToGuarantee')) {
        throw new OfferTermsError(
            'This offer has pricing version 1, which prices the human review per meeting. Change its review on the admin page.');
    }

    // The form stores "no physical presence" and "no rental price" as null, never as 0.
    const physicalPresenceHours = pick('physicalPresenceHours') || null;
    const equipmentRentalPrice = pick('equipmentRentalPrice') || null;
    if (input.physicalPresenceMinimumCharge && physicalPresenceHours === null) {
        throw new OfferTermsError('physicalPresenceMinimumCharge needs physicalPresenceHours above zero.');
    }

    return {
        type: pick('type'),
        version,
        startDate,
        endDate,
        recipientName: pick('recipientName'),
        platformPrice: pick('platformPrice'),
        ingestionPerHourPrice: pick('ingestionPerHourPrice'),
        hoursToIngest,
        discountPercentage: pick('discountPercentage'),
        meetingsToIngest: base.meetingsToIngest ?? null,
        hoursToGuarantee,
        cityId: pick('cityId'),
        correctnessGuarantee,
        equipmentRentalPrice,
        equipmentRentalName: pick('equipmentRentalName'),
        equipmentRentalDescription: pick('equipmentRentalDescription'),
        physicalPresenceHours,
        // The minimum charge is a term of physical presence only.
        physicalPresenceMinimumCharge: physicalPresenceHours !== null && pick('physicalPresenceMinimumCharge'),
        agreed: pick('agreed'),
        adam: pick('adam'),
        extendedUntil,
        extensionAdam: pick('extensionAdam'),
    };
}

/** The terms of `next` that differ from `current`: the data of an update, and its report. */
export function changedOfferTerms(current: OfferTermsData, next: OfferTermsData): Partial<OfferTermsData> {
    const keys = Object.keys(next) as (keyof OfferTermsData)[];
    return Object.fromEntries(keys.filter(key => !sameValue(current[key], next[key])).map(key => [key, next[key]]));
}
