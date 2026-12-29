/** @jest-environment node */
import { NextRequest } from 'next/server'
import type { Offer } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { POST as createReport } from '@/app/api/admin/reports/route'
import { ensureFixtures } from '@/lib/db/fixtures'
import { ensureOffersFixture, LAPSED_CITY_ID, RENEWED_CITY_ID } from '@/lib/db/offersFixture'
import { getContract, getContractCities } from '@/lib/db/contracts'
import { ensureSerbianFixture } from '@/lib/db/serbianFixture'
import { getReportMeetings } from '@/lib/db/reportMeetings'
import { contractPeriod, describeContractUsage, offerTimeZone } from '@/lib/offers/contractView'
import { getDisplayState } from '@/lib/offers/state'
import { dayBounds } from '@/lib/dates/dayBounds'
import { formatCurrency } from '@/lib/utils'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { signInAsSuperAdmin } from '../helpers/factories'
import { docxPart } from '../helpers/docx'

/** The state of each offer on a day, as the offers page shows it. */
async function statesOn(now: Date): Promise<Record<string, string>> {
    const stored = await prisma.offer.findMany()
    const cities = await getContractCities(stored.flatMap(offer => offer.cityId ?? []))
    const offers = stored.map(offer => ({ ...offer, timeZone: offerTimeZone(cities.get(offer.cityId ?? '')) }))
    const siblings = (offer: Offer) => offer.cityId ? offers.filter(o => o.cityId === offer.cityId) : [offer]
    return Object.fromEntries(offers.map(offer => [offer.id, getDisplayState(offer, siblings(offer), now)]))
}

const STATES = {
    'seed-offer-ended': 'expired',
    'seed-offer-renewal': 'active',
    'seed-offer-extended': 'expired',
    'seed-offer-draft-old': 'superseded',
    'seed-offer-draft-new': 'pending',
    'seed-offer-upcoming': 'upcoming',
    'seed-offer-prospect': 'pending',
    'seed-offer-no-city': 'pending',
}

async function counts() {
    return {
        cities: await prisma.city.count(),
        offers: await prisma.offer.count(),
        meetings: await prisma.councilMeeting.count(),
        utterances: await prisma.utterance.count(),
        operators: await prisma.meetingOperator.count(),
        tasks: await prisma.taskStatus.count(),
        users: await prisma.user.count(),
        rights: await prisma.administers.count(),
    }
}

describe('ensureOffersFixture', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    // The first and the last day of a month, a leap day, and both sides of a change of the clocks.
    test.each([
        '2026-12-26T10:00:00Z', '2026-12-31T22:30:00Z', '2027-01-01T00:00:00Z', '2028-02-29T12:00:00Z', '2027-03-31T20:59:00Z', '2027-10-31T23:00:00Z',
    ])('gives each offer its state on the day of the run: %s', async (day) => {
        const now = new Date(day)
        await ensureOffersFixture(prisma, undefined, now)
        expect(await statesOn(now)).toEqual(STATES)
        // Every meeting is inside the contract that ended.
        const ended = await prisma.offer.findUniqueOrThrow({ where: { id: 'seed-offer-ended' } })
        expect(await prisma.councilMeeting.count({ where: { cityId: RENEWED_CITY_ID, dateTime: { gte: ended.startDate, lte: ended.endDate } } })).toBe(3)
    })

    test('a later run adds no rows and moves the dates', async () => {
        await ensureFixtures(prisma)
        const first = await counts()
        await ensureFixtures(prisma)
        expect(await counts()).toEqual(first)

        const later = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000)
        await ensureOffersFixture(prisma, undefined, later)
        expect(await counts()).toEqual(first)
        expect(await statesOn(later)).toEqual(STATES)
    })

    // The last two runs are in the hour in which Athens is in the next month and Belgrade is not.
    test.each([
        { day: '2026-12-26T10:00:00Z', belgrade: ['2026-12-01', '2027-01-01', '2027-12-31'], noCity: ['2026-12-01', '2027-01-01', '2027-12-31'] },
        { day: '2026-12-31T22:30:00Z', belgrade: ['2026-12-01', '2027-01-01', '2027-12-31'], noCity: ['2027-01-01', '2027-02-01', '2028-01-31'] },
        { day: '2027-06-30T21:30:00Z', belgrade: ['2027-06-01', '2027-07-01', '2028-06-30'], noCity: ['2027-07-01', '2027-08-01', '2028-07-31'] },
    ])('takes the dates of an offer in the zone of its city, and of an offer with no city in Athens: $day', async ({ day, belgrade, noCity }) => {
        const now = new Date(day)
        await ensureSerbianFixture(prisma)
        await ensureOffersFixture(prisma, undefined, now)
        const datesOf = (id: string) => prisma.offer.findUniqueOrThrow({ where: { id }, select: { createdAt: true, startDate: true, endDate: true } })
        const midnights = ([createdAt, startDate, endDate]: string[], timeZone: string) => ({
            createdAt: dayBounds(createdAt, timeZone).start, startDate: dayBounds(startDate, timeZone).start, endDate: dayBounds(endDate, timeZone).start,
        })
        expect(await datesOf('seed-offer-prospect')).toEqual(midnights(belgrade, 'Europe/Belgrade'))
        expect(await datesOf('seed-offer-no-city')).toEqual(midnights(noCity, 'Europe/Athens'))
        expect(await statesOn(now)).toEqual(STATES)
    })

    test('a second run puts back the terms that someone changed', async () => {
        await ensureOffersFixture(prisma)
        const where = { id: 'seed-offer-no-city' }
        await prisma.offer.update({ where, data: { meetingsToIngest: 12, hoursToGuarantee: 1, extensionAdam: '00SYMV000000009' } })
        await ensureOffersFixture(prisma)
        expect(await prisma.offer.findUniqueOrThrow({ where })).toMatchObject({ meetingsToIngest: null, hoursToGuarantee: 100, extensionAdam: null })
    })

    // A report that takes the prices of the wrong contract must show other amounts.
    test('gives the ended contract and its renewal different prices', async () => {
        await ensureOffersFixture(prisma)
        const [ended, renewal] = await Promise.all(['seed-offer-ended', 'seed-offer-renewal'].map(id => prisma.offer.findUniqueOrThrow({ where: { id } })))
        expect(ended.cityId).toBe(renewal.cityId)
        expect(renewal.platformPrice).not.toBe(ended.platformPrice)
        expect(renewal.ingestionPerHourPrice).not.toBe(ended.ingestionPerHourPrice)
        expect(renewal.discountPercentage).not.toBe(ended.discountPercentage)
    })

    test('keeps its customers away from the crons and its meetings from readers', async () => {
        await ensureOffersFixture(prisma)
        const cities = await prisma.city.findMany({
            where: { id: { in: [RENEWED_CITY_ID, LAPSED_CITY_ID] } },
            include: { administrativeBodies: true, councilMeetings: true },
        })
        expect(cities).toHaveLength(2)
        for (const city of cities) {
            expect(city).toMatchObject({ status: 'supported', diavgeiaUid: null })
            expect(city.administrativeBodies.filter(body => body.youtubeChannelUrl)).toEqual([])
            expect(city.councilMeetings.filter(meeting => meeting.released)).toEqual([])
        }
    })

    test('gives a report on the ended contract the amount that get_contract_usage gives', async () => {
        await ensureOffersFixture(prisma)
        await signInAsSuperAdmin()
        const contract = (await getContract('seed-offer-ended'))!
        const city = (await getContractCities([RENEWED_CITY_ID])).get(RENEWED_CITY_ID)!
        const period = contractPeriod(contract, city)
        const { amount, usage } = describeContractUsage(contract, city, period, await getReportMeetings(city, period.from, period.to))
        // The 20-minute meeting costs a full hour of the operator.
        expect(usage).toEqual({ meetings: 3, hours: 3.833, operatorHours: 3 })

        const response = await createReport(new NextRequest('http://localhost/api/admin/reports', {
            method: 'POST',
            body: JSON.stringify({ cityId: city.id, startDate: period.from, endDate: period.to, contractReference: contract.adam }),
        }))
        expect(response.status).toBe(200)
        const xml = await docxPart(new Uint8Array(await response.arrayBuffer()))
        expect(xml.replace(/<[^>]+>/g, '')).toContain(formatCurrency(amount.total))
    })
})
