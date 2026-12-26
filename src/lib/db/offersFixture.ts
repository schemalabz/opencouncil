import type { Offer, Prisma, PrismaClient } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { dayBefore, dayBounds } from '@/lib/dates/dayBounds';
import { DEFAULT_TIMEZONE } from '@/lib/formatters/time';
import { defaultTierOf } from '@/lib/utils/bodyTier';
import { CURRENT_OFFER_VERSION } from '@/lib/pricing/config';
import { REGION_FIXTURE_CITY_ID } from '@/lib/db/regionFixture';
import { SERBIAN_FIXTURE_CITY_ID } from '@/lib/db/serbianFixture';
// No `server-only`: `npm run seed` imports this module through tsx, outside Next.js.

/** A customer whose contract ended last month, and whose renewal is in effect. */
export const RENEWED_CITY_ID = 'seed-offers-renewed';
/** A customer whose contract and its extension ended, with a renewal that nobody has signed. */
export const LAPSED_CITY_ID = 'seed-offers-lapsed';

/** The zone of these two customers. */
const CUSTOMER_TIME_ZONE = 'Europe/Athens';
const OPERATOR_ID = 'seed-offers-operator';

/** The first day (`YYYY-MM-DD`) of the month that is `months` away from the month of `now` in a time zone. */
function monthStart(now: Date, months: number, timeZone: string): string {
    const [year, month] = formatInTimeZone(now, timeZone, 'yyyy-MM').split('-').map(Number);
    return new Date(Date.UTC(year, month - 1 + months, 1)).toISOString().slice(0, 10);
}

/** A stored date of an offer is the midnight of its city, as the MCP offer tools save it. */
const midnight = (day: string, timeZone: string) => dayBounds(day, timeZone).start;

/**
 * Offers in every state of their life. The seed artifact holds no offer,
 * because offers are private, so without this fixture the offers page, the
 * offer letters, the progress report and the contract tools of the MCP server
 * are empty on a local database and on a preview.
 *
 * | City                         | Offers |
 * |------------------------------|--------|
 * | `seed-offers-renewed`        | a contract that ended with last month; its renewal, agreed without an ΑΔΑΜ, in effect since the first of this month |
 * | `seed-offers-lapsed`         | a contract that ended, with an extension that ended too; two pending renewals, of which the newer one replaces the older one |
 * | the region review fixture    | a signed contract that starts next month |
 * | the Serbian review fixture   | a pending offer |
 * | none                         | a pending offer |
 *
 * The state of an offer depends on today, so the dates move with the day of
 * the run. Run `npm run seed -- fixtures` again on an old database.
 *
 * The two customers are fictional, because an offer letter opens without a
 * login, and because an invented contract must not change the report of a real
 * municipality. Their names are invented and are no ordinary words, because the
 * search reads the name of a city in a query as a filter. They are `supported`,
 * because the progress report lists customers only. No cron starts work for
 * them: they have no `diavgeiaUid`, and their council has no YouTube channel.
 * Their meetings are not released.
 */
export async function ensureOffersFixture(db: PrismaClient, log: (line: string) => void = () => {}, now: Date = new Date()): Promise<void> {
    log('Seeding offers fixture...');

    const cities = [
        { id: RENEWED_CITY_ID, name: 'Νεφελανθία', name_en: 'Nefelanthia', name_municipality: 'Δήμος Νεφελανθίας', name_municipality_en: 'Municipality of Nefelanthia' },
        { id: LAPSED_CITY_ID, name: 'Μελιρρόη', name_en: 'Melirroi', name_municipality: 'Δήμος Μελιρρόης', name_municipality_en: 'Municipality of Melirroi' },
    ];
    for (const { id, ...names } of cities) {
        const city = {
            ...names,
            timezone: CUSTOMER_TIME_ZONE,
            status: 'supported' as const,
            authorityType: 'municipality' as const,
            language: 'el' as const,
            realm: 'greece' as const,
        };
        await db.city.upsert({ where: { id }, update: city, create: { id, ...city } });
    }

    const zones = new Map((await db.city.findMany({
        where: { id: { in: [RENEWED_CITY_ID, LAPSED_CITY_ID, REGION_FIXTURE_CITY_ID, SERBIAN_FIXTURE_CITY_ID] } },
        select: { id: true, timezone: true },
    })).map(city => [city.id, city.timezone]));
    // The rule of `offerTimeZone`, whose module imports `server-only` code.
    const zoneOf = (cityId: string | null) => (cityId && zones.get(cityId)) || DEFAULT_TIMEZONE;

    // Every term that an offer below can leave out, so a second run resets each one.
    const terms = {
        type: 'pilot',
        version: CURRENT_OFFER_VERSION,
        platformPrice: 600,
        ingestionPerHourPrice: 9,
        hoursToIngest: 100,
        meetingsToIngest: null,
        hoursToGuarantee: 100,
        discountPercentage: 10,
        correctnessGuarantee: true,
        respondToName: 'Υπεύθυνος Προσφορών',
        respondToEmail: 'offers@example.com',
        respondToPhone: '2100000000',
        agreed: false,
        adam: null,
        extendedUntil: null,
        extensionAdam: null,
        physicalPresenceHours: null,
        physicalPresenceMinimumCharge: false,
        equipmentRentalPrice: null,
        equipmentRentalName: null,
        equipmentRentalDescription: null,
    } satisfies Omit<Offer, 'id' | 'createdAt' | 'updatedAt' | 'startDate' | 'endDate' | 'cityId' | 'recipientName'>;
    /**
     * The city of an offer, and its dates in the zone of that city: a year from
     * the first of a month. The offer was made one month before it starts,
     * unless `createdMonths` says else.
     */
    const year = (cityId: string | null, months: number, createdMonths = months - 1) => {
        const timeZone = zoneOf(cityId);
        return {
            cityId,
            startDate: midnight(monthStart(now, months, timeZone), timeZone),
            endDate: midnight(dayBefore(monthStart(now, months + 12, timeZone)), timeZone),
            createdAt: midnight(monthStart(now, createdMonths, timeZone), timeZone),
        };
    };

    const offers: (Omit<Prisma.OfferUncheckedCreateInput, 'id'> & { id: string })[] = [
        {
            ...terms, id: 'seed-offer-ended', recipientName: 'Δήμο Νεφελανθίας',
            ...year(RENEWED_CITY_ID, -12), adam: '00SYMV000000001',
            physicalPresenceHours: 50, physicalPresenceMinimumCharge: true,
            equipmentRentalPrice: 150, equipmentRentalName: 'Εξοπλισμός καταγραφής', equipmentRentalDescription: 'Κάμερα και μικρόφωνα',
        },
        // Other prices than the contract before it, so a mix-up of the two shows.
        {
            ...terms, id: 'seed-offer-renewal', recipientName: 'Δήμο Νεφελανθίας',
            ...year(RENEWED_CITY_ID, 0), agreed: true, platformPrice: 900, ingestionPerHourPrice: 12, discountPercentage: 0,
        },
        {
            ...terms, id: 'seed-offer-extended', recipientName: 'Δήμο Μελιρρόης',
            ...year(LAPSED_CITY_ID, -14), adam: '00SYMV000000002', extendedUntil: midnight(dayBefore(monthStart(now, 0, CUSTOMER_TIME_ZONE)), CUSTOMER_TIME_ZONE), extensionAdam: '00SYMV000000003',
        },
        {
            ...terms, id: 'seed-offer-draft-old', recipientName: 'Δήμο Μελιρρόης',
            ...year(LAPSED_CITY_ID, 0, -2), platformPrice: 800,
        },
        {
            ...terms, id: 'seed-offer-draft-new', recipientName: 'Δήμο Μελιρρόης',
            ...year(LAPSED_CITY_ID, 0, -1), platformPrice: 700,
        },
        {
            ...terms, id: 'seed-offer-upcoming', recipientName: 'Περιφέρεια Θεσσαλίας',
            ...year(REGION_FIXTURE_CITY_ID, 1), adam: '00SYMV000000004', platformPrice: 1200,
        },
        {
            ...terms, id: 'seed-offer-prospect', recipientName: 'Градска општина Београд',
            ...year(SERBIAN_FIXTURE_CITY_ID, 1, 0),
        },
        {
            ...terms, id: 'seed-offer-no-city', recipientName: 'Δήμο χωρίς σελίδα',
            ...year(null, 1, 0),
        },
    ];
    for (const { id, ...offer } of offers) {
        await db.offer.upsert({ where: { id }, update: offer, create: { id, ...offer } });
    }

    // The use that the report on the ended contract charges: 3 hours and 50
    // minutes in three meetings. An operator was at two of them, and the short
    // one costs a full hour of physical presence.
    const councilId = 'seed-offers-council';
    const council = {
        name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council', type: 'council' as const,
        tier: defaultTierOf('council'), cityId: RENEWED_CITY_ID,
    };
    await db.administrativeBody.upsert({ where: { id: councilId }, update: council, create: { id: councilId, ...council } });

    // A name for the operator column. It has no rights and nobody logs in as it.
    const operator = { name: 'Χειριστής Νεφελανθίας', email: 'seed-offers-operator@example.com' };
    await db.user.upsert({ where: { id: OPERATOR_ID }, update: operator, create: { id: OPERATOR_ID, ...operator } });

    const meetings = [
        { id: 'seed-offers-meeting-1', months: -9, minutes: 120, hasOperator: true },
        { id: 'seed-offers-meeting-2', months: -5, minutes: 90, hasOperator: false },
        { id: 'seed-offers-meeting-3', months: -2, minutes: 20, hasOperator: true },
    ];
    for (const { id, months, minutes, hasOperator } of meetings) {
        const cityId = RENEWED_CITY_ID;
        const dateTime = new Date(midnight(monthStart(now, months, CUSTOMER_TIME_ZONE), CUSTOMER_TIME_ZONE).getTime() + (9 * 24 + 18) * 60 * 60 * 1000);
        const meeting = { dateTime, administrativeBodyId: councilId, kind: 'ordinary' as const, released: false };
        await db.councilMeeting.upsert({ where: { cityId_id: { cityId, id } }, update: meeting, create: { cityId, id, ...meeting } });

        // The duration of a meeting runs from its first utterance to its last one.
        const segment = { cityId, meetingId: id, speakerTagId: `${id}-tag`, startTimestamp: 0, endTimestamp: minutes * 60 };
        await db.speakerTag.upsert({ where: { id: segment.speakerTagId }, update: {}, create: { id: segment.speakerTagId, label: 'Πρόεδρος' } });
        await db.speakerSegment.upsert({ where: { id: `${id}-segment` }, update: segment, create: { id: `${id}-segment`, ...segment } });
        const utterances = [
            { id: `${id}-utt-first`, text: 'Κηρύσσω την έναρξη της συνεδρίασης.', startTimestamp: 0, endTimestamp: 5 },
            { id: `${id}-utt-last`, text: 'Κηρύσσω τη λήξη της συνεδρίασης.', startTimestamp: minutes * 60 - 5, endTimestamp: minutes * 60 },
        ];
        for (const { id: utteranceId, ...utterance } of utterances) {
            const data = { ...utterance, speakerSegmentId: `${id}-segment` };
            await db.utterance.upsert({ where: { id: utteranceId }, update: data, create: { id: utteranceId, ...data } });
        }

        // Done, so the review and upload lists of the admin have no work here.
        for (const type of ['transcribe', 'humanReview']) {
            const task = { type, status: 'succeeded', cityId, councilMeetingId: id, requestBody: JSON.stringify({ seeded: true }), createdAt: dateTime };
            await db.taskStatus.upsert({ where: { id: `${id}-${type}` }, update: task, create: { id: `${id}-${type}`, ...task } });
        }

        if (hasOperator) {
            await db.meetingOperator.upsert({
                where: { meetingCityId_meetingId: { meetingCityId: cityId, meetingId: id } },
                update: { userId: OPERATOR_ID },
                create: { meetingCityId: cityId, meetingId: id, userId: OPERATOR_ID },
            });
        }
    }

    log('Offers fixture seeded.');
}
