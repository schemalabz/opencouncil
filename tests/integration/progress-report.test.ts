/** @jest-environment node */
jest.mock('@/components/admin/reports/ReportForm', () => ({ ReportForm: () => null }))

import { NextRequest } from 'next/server'
import prisma from '@/lib/db/prisma'
import { POST as createReport } from '@/app/api/admin/reports/route'
import ReportsPage from '@/app/[locale]/(admin)/admin/reports/page'
import { vmsg } from '@/lib/zod-schemas/messages'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createCity, createMeeting, createSpeakerSegment, createSpeakerTag, createUtterance, signInAsSuperAdmin } from '../helpers/factories'
import { makeOffer } from '../helpers/builders'
import { docxParts } from '../helpers/docx'
import { __setSessionEmail } from '../mocks/auth'

const cityId = 'testcity'

/** The contract that ended, at 100 €/month and 10 €/hour with a 10% discount. */
const ended = makeOffer({
    id: 'ended', startDay: '2025-12-04', endDay: '2026-12-03',
    platformPrice: 100, ingestionPerHourPrice: 10, discountPercentage: 10, adam: '25SYMV000000001',
})
/** Its renewal, which starts on the next day at other prices. */
const renewal = makeOffer({
    id: 'renewal', startDay: '2026-12-04', endDay: '2027-12-03',
    platformPrice: 700, ingestionPerHourPrice: 70, discountPercentage: 0, adam: '26SYMV000000002',
})

function requestReport(startDate: string, endDate: string) {
    return createReport(new NextRequest('http://localhost/api/admin/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cityId, startDate, endDate, contractReference: 'REF' }),
    }))
}

/** The text of the document, and the targets of its links. */
async function readReport(response: Response) {
    expect(response.status).toBe(200)
    const parts = await docxParts(new Uint8Array(await response.arrayBuffer()))
    return {
        text: parts['word/document.xml'].replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' '),
        links: parts['word/_rels/document.xml.rels'],
    }
}

async function expectRefusal(response: Response, key: Parameters<typeof vmsg>[0]) {
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: vmsg(key) })
}

describe('POST /api/admin/reports', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        await createCity({ id: cityId, status: 'supported' })
        await signInAsSuperAdmin()

        // A meeting of two hours in the ended contract.
        await createMeeting(cityId, { id: 'autumn', dateTime: new Date('2026-10-14T15:00:00Z') })
        const { id: speakerTagId } = await createSpeakerTag()
        const segment = await createSpeakerSegment('autumn', cityId, { speakerTagId, startTimestamp: 0, endTimestamp: 7200 })
        await createUtterance(segment.id, { startTimestamp: 0, endTimestamp: 7200 })
    })

    it('uses the contract of the period, not the renewal that is in effect today (#1086)', async () => {
        await prisma.offer.createMany({ data: [ended, renewal] })

        const { text, links } = await readReport(await requestReport('2026-06-04', '2026-12-03'))

        expect(text).toContain('Πλατφόρμα100,00 €/μήνα × 6 μήνες600,00 €')
        expect(text).toContain('Ψηφιοποίηση συνεδριάσεων10,00 €/ώρα × 2 ώρες20,00 €')
        expect(text).toContain('10%-62,00 €')
        expect(links).toContain('/offer-letter/ended')
        expect(links).not.toContain('/offer-letter/renewal')
    })

    it('uses the ended contract while nobody has signed the newer renewal', async () => {
        await prisma.offer.createMany({ data: [ended, { ...renewal, agreed: false, adam: null }] })

        const { links } = await readReport(await requestReport('2026-06-04', '2026-12-03'))

        expect(links).toContain('/offer-letter/ended')
    })

    it('uses the renewal from its first day', async () => {
        await prisma.offer.createMany({ data: [ended, renewal] })

        const { links } = await readReport(await requestReport('2026-12-04', '2027-06-03'))

        expect(links).toContain('/offer-letter/renewal')
    })

    it('refuses a period that covers days of two contracts', async () => {
        await prisma.offer.createMany({ data: [ended, renewal] })

        await expectRefusal(await requestReport('2026-06-04', '2026-12-04'), 'reportPeriodSeveralContracts')
    })

    it('gives the days of a renewal to the renewal while an extension of the old contract runs', async () => {
        const extended = { ...ended, extendedUntil: makeOffer({ endDay: '2026-12-31' }).endDate }
        await prisma.offer.createMany({ data: [extended, renewal] })

        await expectRefusal(await requestReport('2026-12-01', '2026-12-20'), 'reportPeriodSeveralContracts')
        await expectRefusal(await requestReport('2026-06-04', '2026-12-04'), 'reportPeriodSeveralContracts')
        expect((await readReport(await requestReport('2026-12-04', '2026-12-20'))).links).toContain('/offer-letter/renewal')
        expect((await readReport(await requestReport('2026-06-04', '2026-12-03'))).links).toContain('/offer-letter/ended')
    })

    it('reports on the extension of a contract that has no renewal', async () => {
        await prisma.offer.create({ data: { ...ended, extendedUntil: makeOffer({ endDay: '2027-02-03' }).endDate } })

        const { text, links } = await readReport(await requestReport('2026-08-04', '2027-02-03'))

        expect(text).toContain('Πλατφόρμα100,00 €/μήνα × 6 μήνες600,00 €')
        expect(links).toContain('/offer-letter/ended')
        await expectRefusal(await requestReport('2026-08-04', '2027-02-04'), 'reportPeriodNoContract')
    })

    it('refuses a period that no signed contract covers', async () => {
        await prisma.offer.createMany({ data: [ended, { ...renewal, agreed: false, adam: null }] })

        await expectRefusal(await requestReport('2026-12-04', '2027-06-03'), 'reportPeriodNoContract')
        await expectRefusal(await requestReport('2025-12-03', '2026-06-03'), 'reportPeriodNoContract')
    })

    it('refuses a period of one day, and takes a period of two', async () => {
        await prisma.offer.create({ data: ended })

        await expectRefusal(await requestReport('2026-12-03', '2026-12-03'), 'reportPeriodOneDay')
        expect((await requestReport('2026-12-02', '2026-12-03')).status).toBe(200)
    })

    it('gives the reason about the contract for a day that no contract covers, as the form does', async () => {
        await expectRefusal(await requestReport('2026-12-04', '2026-12-04'), 'reportCityNoContract')

        await prisma.offer.create({ data: ended })
        await expectRefusal(await requestReport('2026-12-04', '2026-12-04'), 'reportPeriodNoContract')
    })

    it('refuses a period that ends before it starts', async () => {
        await prisma.offer.create({ data: ended })

        const response = await requestReport('2026-12-03', '2026-12-02')
        expect(response.status).toBe(400)
        expect((await response.json()).error).toEqual([expect.objectContaining({ path: ['endDate'], message: 'endDate must not be before startDate' })])
    })

    it('refuses a visitor', async () => {
        __setSessionEmail(null)

        expect((await requestReport('2026-06-04', '2026-12-03')).status).toBe(401)
    })
})

describe('the page of the progress report', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    // The default period of the form reads the first contract as the newest one.
    it('gives the form the contracts of a city, the newest first', async () => {
        await resetDatabase(prisma)
        await createCity({ id: cityId, status: 'supported' })
        await signInAsSuperAdmin()
        await prisma.offer.createMany({ data: [ended, renewal] })

        expect((await ReportsPage()).props.contracts[cityId]).toEqual([
            { id: 'renewal', adam: renewal.adam, startDay: '2026-12-04', lastDay: '2027-12-03' },
            { id: 'ended', adam: ended.adam, startDay: '2025-12-04', lastDay: '2026-12-03' },
        ])
    })
})
