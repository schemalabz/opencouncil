/** @jest-environment node */

// A write refreshes the cache of the city's meetings; there is no Next request here.
jest.mock('next/cache', () => ({ revalidateTag: jest.fn(), revalidatePath: jest.fn() }))

import { revalidateTag } from 'next/cache'
import prisma from '@/lib/db/prisma'
import { getHeldDecision, linkCandidate, resetReading, saveDecision, unlinkDecision } from '@/lib/db/decisionLinks'
import { DecisionWriteError } from '@/lib/utils/decisionWriteCause'
import { resetDatabase } from '../helpers/test-db'
import { createCity, createMeeting, createPerson, createSubject } from '../helpers/factories'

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

        expect(await unlinkDecision(cityId, 'm1', 's1')).toEqual({ candidateReturned: true })

        expect(await prisma.decision.count()).toBe(0)
        expect(await prisma.decisionCandidate.findUnique({ where: { id: candidate.id } })).toMatchObject({ decisionId: null, councilMeetingId: 'm1' })
    })

    it('says that no candidate returned for a decision linked by URL, or for a subject without a decision', async () => {
        await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://vrilissia.gr/171.pdf', decisionNumber: '171/2025' })

        expect(await unlinkDecision(cityId, 'm1', 's1')).toEqual({ candidateReturned: false })
        expect(await unlinkDecision(cityId, 'm1', 's2')).toEqual({ candidateReturned: false })
    })

    it('refuses a subject of another meeting', async () => {
        expect(await causeOf(unlinkDecision(cityId, 'm1', 'other'))).toEqual({ code: 'subjectNotFound' })
    })
})

describe('resetReading', () => {
    const readS1 = async () => {
        await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://vrilissia.gr/171.pdf', decisionNumber: '171/2025' })
        await prisma.decision.update({
            where: { subjectId: 's1' },
            data: { extraction: { voteResult: 'Ομόφωνα' }, extractorVersion: '4', voteResultPhrase: 'Ομόφωνα', declaredItemNumber: 1 },
        })
    }
    /** A derived attendance row of a subject, as the derivation writes one for each subject of the order. */
    const attendanceRow = async (subjectId: string) => {
        const person = await createPerson(cityId, { name: 'Άννα Αλεξίου' })
        await prisma.subjectAttendance.create({ data: { subjectId, personId: person.id, status: 'PRESENT', source: 'decision' } })
    }
    const rowsOf = (subjectId: string) => prisma.subjectAttendance.count({ where: { subjectId } })

    it('clears the reading and the derived rows, keeps the link, and refreshes the cache', async () => {
        await readS1()
        await attendanceRow('s1')
        jest.mocked(revalidateTag).mockClear()

        expect(await resetReading(cityId, 'm1', 's1')).toMatchObject({ decisionNumber: '171/2025', pdfUrl: 'https://vrilissia.gr/171.pdf' })

        expect(await prisma.decision.findUnique({ where: { subjectId: 's1' } })).toMatchObject({
            pdfUrl: 'https://vrilissia.gr/171.pdf', decisionNumber: '171/2025',
            extraction: null, extractorVersion: null, voteResultPhrase: null, declaredItemNumber: null,
        })
        expect(await rowsOf('s1')).toBe(0)
        expect(revalidateTag).toHaveBeenCalledWith(`city:${cityId}:meetings`, 'max')
    })

    it('leaves a subject without a decision as it is', async () => {
        await attendanceRow('s2')
        jest.mocked(revalidateTag).mockClear()

        expect(await resetReading(cityId, 'm1', 's2')).toBeNull()

        expect(await rowsOf('s2')).toBe(1)
        expect(revalidateTag).not.toHaveBeenCalled()
    })

    it('refuses a subject of another meeting, and clears nothing', async () => {
        await readS1()

        expect(await causeOf(resetReading(cityId, 'm2', 's1'))).toEqual({ code: 'subjectNotFound' })

        expect(await prisma.decision.findUnique({ where: { subjectId: 's1' } })).toMatchObject({ extractorVersion: '4' })
    })
})

describe('getHeldDecision', () => {
    it('says whether a candidate backs the decision that a subject holds', async () => {
        const candidate = await prisma.decisionCandidate.create({ data: { cityId, ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', readStatus: 'ok', councilMeetingId: 'm1' } })
        await linkCandidate(cityId, 'm1', { candidateId: candidate.id, subjectId: 's1' })
        await saveDecision(cityId, 'm1', { subjectId: 's2', pdfUrl: 'https://vrilissia.gr/171.pdf', decisionNumber: '171/2025' })

        expect(await getHeldDecision('s1')).toMatchObject({ ada: 'ΑΑΑ1-ΒΒ1', candidateBacked: true })
        expect(await getHeldDecision('s2')).toMatchObject({ pdfUrl: 'https://vrilissia.gr/171.pdf', candidateBacked: false })
    })
})

describe('replacing the decision a subject holds', () => {
    const candidate = (ada: string) => prisma.decisionCandidate.create({ data: {
        cityId, ada, pdfUrl: `https://d/${ada}`, readStatus: 'ok', councilMeetingId: 'm1',
    } })

    it('refuses a candidate for a subject that holds a decision, unless the caller replaces it', async () => {
        const old = await candidate('ΑΑΑ1-ΒΒ1')
        const fresh = await candidate('ΓΓΓ2-ΔΔ2')
        await linkCandidate(cityId, 'm1', { candidateId: old.id, subjectId: 's1' })

        expect(await causeOf(linkCandidate(cityId, 'm1', { candidateId: fresh.id, subjectId: 's1' }))).toEqual({ code: 'subjectHasDecision' })
        await linkCandidate(cityId, 'm1', { candidateId: fresh.id, subjectId: 's1' }, { replace: true })

        expect(await prisma.decision.findUnique({ where: { subjectId: 's1' } })).toMatchObject({ ada: 'ΓΓΓ2-ΔΔ2' })
        expect(await prisma.decisionCandidate.findUnique({ where: { id: old.id } })).toMatchObject({ decisionId: null, councilMeetingId: 'm1' })
        expect(await prisma.decision.count()).toBe(1)
    })

    it('swaps a document in, and returns the candidate behind the old one to the meeting', async () => {
        const old = await candidate('ΑΑΑ1-ΒΒ1')
        await linkCandidate(cityId, 'm1', { candidateId: old.id, subjectId: 's1' })
        const before = await prisma.decision.findUniqueOrThrow({ where: { subjectId: 's1' } })

        const after = await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://vrilissia.gr/116.pdf', decisionNumber: '116/2026' }, 'replace')

        expect(after.id).not.toBe(before.id)
        expect(after).toMatchObject({ ada: null, pdfUrl: 'https://vrilissia.gr/116.pdf' })
        expect(await prisma.decisionCandidate.findUnique({ where: { id: old.id } })).toMatchObject({ decisionId: null })
    })

    it('refuses another document when the caller asks not to overwrite, but corrects a number', async () => {
        await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '270/2026' })

        expect(await causeOf(saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://d/other' }, 'refuse')))
            .toEqual({ code: 'subjectHasDecision' })
        await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '269/2026' }, 'refuse')

        expect(await prisma.decision.findUnique({ where: { subjectId: 's1' } })).toMatchObject({ decisionNumber: '269/2026' })
    })

    it('rewrites the decision in place by default, as the decisions page expects', async () => {
        const first = await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://d/1' })
        const second = await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://d/2' })
        expect(second.id).toBe(first.id)
        expect(second.pdfUrl).toBe('https://d/2')
    })

    describe('the session date that the document states', () => {
        const linkWithSessionDate = async () => {
            await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '270/2026' })
            await prisma.decision.update({ where: { subjectId: 's1' }, data: { meetingDate: new Date('2026-09-30T00:00:00Z') } })
        }
        const sessionDate = async () => (await prisma.decision.findUniqueOrThrow({ where: { subjectId: 's1' } })).meetingDate

        it('goes with the old document when another PDF takes its place in place', async () => {
            await linkWithSessionDate()

            await saveDecision(cityId, 'm1', { subjectId: 's1', pdfUrl: 'https://vrilissia.gr/116.pdf', decisionNumber: '116/2026' })

            expect(await sessionDate()).toBeNull()
        })

        it('stays when a number of the same document is corrected', async () => {
            await linkWithSessionDate()

            await saveDecision(cityId, 'm1', { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '269/2026' })

            expect(await sessionDate()).toEqual(new Date('2026-09-30T00:00:00Z'))
        })
    })
})

describe('the cache of the city\'s meetings', () => {
    it('is refreshed after each link write, and not after a refused one', async () => {
        const candidate = await prisma.decisionCandidate.create({ data: { cityId, ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', readStatus: 'ok', councilMeetingId: 'm1' } })
        const writes = [
            () => linkCandidate(cityId, 'm1', { candidateId: candidate.id, subjectId: 's1' }),
            () => saveDecision(cityId, 'm1', { subjectId: 's2', pdfUrl: 'https://vrilissia.gr/171.pdf' }),
            () => unlinkDecision(cityId, 'm1', 's1'),
        ]
        for (const write of writes) {
            jest.mocked(revalidateTag).mockClear()
            await write()
            expect(revalidateTag).toHaveBeenCalledWith(`city:${cityId}:meetings`, 'max')
        }

        jest.mocked(revalidateTag).mockClear()
        expect(await causeOf(saveDecision(cityId, 'm1', { subjectId: 'other', pdfUrl: 'https://d/2' }))).toEqual({ code: 'subjectNotFound' })
        expect(revalidateTag).not.toHaveBeenCalled()
    })
})
