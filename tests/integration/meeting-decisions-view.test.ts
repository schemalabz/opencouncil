/** @jest-environment node */

import prisma from '@/lib/db/prisma'
import { getRecentAdaLookups } from '@/lib/db/adaLookups'
import { getMeetingDecisionsView } from '@/lib/db/meetingDecisionsView'
import { ADA_LOOKUP_SETTLE_MS } from '@/lib/db/types/adaLookups'
import { resetDatabase } from '../helpers/test-db'
import { createCity, createMeeting, createSubject, createTaskStatus } from '../helpers/factories'

const cityId = 'c1'
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000)

async function lookupPoll(adas: string[], lookups: object[], createdAt: Date, meetingId = 'm1') {
    const task = await createTaskStatus(meetingId, cityId, {
        type: 'pollDecisions', status: 'succeeded', createdAt,
        requestBody: JSON.stringify({ lookupAdas: adas }),
        responseBody: JSON.stringify({ lookups }),
    })
    // An ended task, so a found ΑΔΑ without a candidate reads as found, not running.
    await prisma.taskStatus.update({ where: { id: task.id }, data: { updatedAt: new Date(Date.now() - ADA_LOOKUP_SETTLE_MS - 1000) } })
    return task
}

beforeEach(async () => {
    await resetDatabase(prisma)
    await createCity({ id: cityId, diavgeiaUid: '6104' })
    await createMeeting(cityId, { id: 'm1', dateTime: new Date('2026-09-30T10:00:00Z') })
})

describe('getRecentAdaLookups', () => {
    it('reads every typed ΑΔΑ of the recent polls, newest first, with its outcome', async () => {
        const older = await lookupPoll(['ΑΑΑ1-ΒΒ1'], [{ ada: 'ΑΑΑ1-ΒΒ1', outcome: 'not_found', organizationId: null, organizationLabel: null }], minutesAgo(30))
        const newer = await lookupPoll(['ΓΓΓ2-ΔΔ2'], [{ ada: 'ΓΓΓ2-ΔΔ2', outcome: 'error', organizationId: null, organizationLabel: null }], minutesAgo(5))

        const lookups = await getRecentAdaLookups(cityId, 'm1')

        expect(lookups.map(l => [l.taskId, l.ada, l.outcome.state])).toEqual([
            [newer.id, 'ΓΓΓ2-ΔΔ2', 'error'],
            [older.id, 'ΑΑΑ1-ΒΒ1', 'notFound'],
        ])
    })

    it('skips the polls that typed no ΑΔΑ, such as the cron\'s', async () => {
        await createTaskStatus('m1', cityId, { type: 'pollDecisions', status: 'succeeded', requestBody: JSON.stringify({ subjects: [] }) })
        expect(await getRecentAdaLookups(cityId, 'm1')).toEqual([])
    })

    it('reads a task with a malformed result as failed, and the other lookups still', async () => {
        const broken = await createTaskStatus('m1', cityId, {
            type: 'pollDecisions', status: 'succeeded', createdAt: minutesAgo(1),
            requestBody: JSON.stringify({ lookupAdas: ['ΓΓΓ2-ΔΔ2'] }), responseBody: '{"lookups": [',
        })
        await lookupPoll(['ΑΑΑ1-ΒΒ1'], [{ ada: 'ΑΑΑ1-ΒΒ1', outcome: 'not_found', organizationId: null, organizationLabel: null }], minutesAgo(30))

        const lookups = await getRecentAdaLookups(cityId, 'm1')

        expect(lookups.map(l => [l.taskId === broken.id, l.outcome.state])).toEqual([[true, 'failed'], [false, 'notFound']])
    })

    it('reads only the polls of the meeting asked for', async () => {
        await createMeeting(cityId, { id: 'm2', dateTime: new Date('2026-10-07T10:00:00Z') })
        await lookupPoll(['ΑΑΑ1-ΒΒ1'], [], minutesAgo(5), 'm2')
        expect(await getRecentAdaLookups(cityId, 'm1')).toEqual([])
    })
})

describe('getMeetingDecisionsView', () => {
    it('refuses a meeting that does not exist', async () => {
        await expect(getMeetingDecisionsView(cityId, 'no-such-meeting')).rejects.toThrow('Council meeting not found')
    })

    it('lists the subjects that take a decision in agenda order, with the decisions and candidates', async () => {
        await createSubject('m1', cityId, { id: 's2', name: 'Second', agendaItemIndex: 2 })
        await createSubject('m1', cityId, { id: 's1', name: 'First', agendaItemIndex: 1 })
        await createSubject('m1', cityId, { id: 's9', name: 'Withdrawn', agendaItemIndex: 3, withdrawn: true })
        const decision = await prisma.decision.create({ data: { subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', decisionNumber: '1/2026', extraction: { subjectId: 's1' }, extractorVersion: '4' } })
        await prisma.decisionCandidate.create({ data: { cityId, ada: 'ΑΑΑ1-ΒΒ1', pdfUrl: 'https://d/1', readStatus: 'ok', councilMeetingId: 'm1', decisionId: decision.id } })
        await prisma.decisionCandidate.create({ data: { cityId, ada: 'ΓΓΓ2-ΔΔ2', pdfUrl: 'https://d/2', readStatus: 'ok', councilMeetingId: 'm1', subjectId: 's2' } })
        await lookupPoll(['ΓΓΓ2-ΔΔ2'], [{ ada: 'ΓΓΓ2-ΔΔ2', outcome: 'found', organizationId: '6104', organizationLabel: null }], minutesAgo(1))

        const view = await getMeetingDecisionsView(cityId, 'm1')

        expect(view.subjects.map(s => s.id)).toEqual(['s1', 's2'])
        expect(view.decisions).toHaveLength(1)
        expect(view.decisions[0]).toMatchObject({ subjectId: 's1', ada: 'ΑΑΑ1-ΒΒ1', candidateBacked: true, extractorVersion: '4' })
        // The view reaches the browser, and the stored reading is large.
        expect(view.decisions[0]).not.toHaveProperty('extraction')
        expect(view.candidates.map(c => [c.ada, c.subjectId])).toEqual([['ΓΓΓ2-ΔΔ2', 's2']])
        // The page tracks its own lookups; only the MCP tool reads them.
        expect(view).not.toHaveProperty('adaLookups')
        const lookups = await getRecentAdaLookups(cityId, 'm1')
        expect(lookups).toHaveLength(1)
        expect(lookups[0].outcome).toMatchObject({ state: 'found', candidateId: view.candidates[0].id })
        expect(view).toHaveProperty('derivation')
        expect(view).toHaveProperty('extractedData')
    })
})
