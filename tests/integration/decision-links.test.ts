/** @jest-environment node */

// A write refreshes the cache of the city's meetings; there is no Next request here.
jest.mock('next/cache', () => ({ revalidateTag: jest.fn(), revalidatePath: jest.fn() }))

import prisma from '@/lib/db/prisma'
import { linkCandidate, saveDecision, unlinkDecision } from '@/lib/db/decisionLinks'
import { DecisionWriteError } from '@/lib/utils/decisionWriteCause'
import { resetDatabase } from '../helpers/test-db'
import { createCity, createMeeting, createSubject } from '../helpers/factories'

const cityId = 'c1'

/** The cause a refused write names, or null when it went through. */
async function causeOf(write: Promise<unknown>) {
    try {
        await write
        return null
    } catch (error) {
        if (error instanceof DecisionWriteError) return error.writeCause
        throw error
    }
}

beforeEach(async () => {
    await resetDatabase(prisma)
    await createCity({ id: cityId, diavgeiaUid: '6104' })
    await createMeeting(cityId, { id: 'm1', dateTime: new Date('2026-09-30T10:00:00Z') })
    await createMeeting(cityId, { id: 'm2', dateTime: new Date('2026-09-30T13:00:00Z') })
    await createSubject('m1', cityId, { id: 's1', name: 'Τροποποίηση ΟΕΥ', agendaItemIndex: 1 })
    await createSubject('m1', cityId, { id: 's2', name: 'Παραχωρήσεις χώρων', agendaItemIndex: 2 })
    await createSubject('m2', cityId, { id: 'other', name: 'Of another meeting', agendaItemIndex: 1 })
})

describe('saveDecision', () => {
    it('links a PDF from outside Diavgeia with its number', async () => {
        await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://vrilissia.gr/171.pdf', decisionNumber: '171/2025' })
        expect(await prisma.decision.findUnique({ where: { subjectId: 's1' } })).toMatchObject({
            ada: null, pdfUrl: 'https://vrilissia.gr/171.pdf', decisionNumber: '171/2025',
        })
    })

    it('corrects the number of the decision a subject holds, in place', async () => {
        const first = await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '270/2026' })
        const fixed = await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '269/2026' })
        expect(fixed.id).toBe(first.id)
        expect(fixed.decisionNumber).toBe('269/2026')
    })

    it('refuses an ΑΔΑ that another subject holds, and names that subject', async () => {
        await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1' })
        expect(await causeOf(saveDecision(cityId, 'm1', { subjectId: 's2', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1' })))
            .toEqual({ code: 'adaLinkedElsewhere', subjectId: 's1' })
    })

    it('refuses a subject of another meeting', async () => {
        expect(await causeOf(saveDecision(cityId, 'm1', { subjectId: 'other', pdfUrl: 'https://d/1' })))
            .toEqual({ code: 'subjectNotFound' })
        expect(await prisma.decision.count()).toBe(0)
    })
})

describe('linkCandidate', () => {
    it('links a candidate of the meeting, and refuses a subject of another meeting', async () => {
        const candidate = await prisma.decisionCandidate.create({ data: { cityId, ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', readStatus: 'ok', councilMeetingId: 'm1' } })

        expect(await causeOf(linkCandidate(cityId, 'm1', { candidateId: candidate.id, subjectId: 'other' }))).toEqual({ code: 'subjectNotFound' })
        await linkCandidate(cityId, 'm1', { candidateId: candidate.id, subjectId: 's1' })

        expect(await prisma.decision.findUnique({ where: { subjectId: 's1' } })).toMatchObject({ ada: 'ΑΑΑ1-ΒΒ1' })
    })
})

describe('unlinkDecision', () => {
    it('returns a candidate that backed the decision to the meeting', async () => {
        const candidate = await prisma.decisionCandidate.create({ data: { cityId, ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', readStatus: 'ok', councilMeetingId: 'm1' } })
        await linkCandidate(cityId, 'm1', { candidateId: candidate.id, subjectId: 's1' })

        await unlinkDecision(cityId, 'm1', 's1')

        expect(await prisma.decision.count()).toBe(0)
        expect(await prisma.decisionCandidate.findUnique({ where: { id: candidate.id } })).toMatchObject({ decisionId: null, councilMeetingId: 'm1' })
    })

    it('refuses a subject of another meeting', async () => {
        expect(await causeOf(unlinkDecision(cityId, 'm1', 'other'))).toEqual({ code: 'subjectNotFound' })
    })
})
