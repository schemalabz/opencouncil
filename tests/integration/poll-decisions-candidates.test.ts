/** @jest-environment node */

// Mock modules with JSX templates that can't be parsed with jsx: "preserve"
jest.mock('@/lib/tasks/generateHighlight', () => ({
    handleGenerateHighlightResult: jest.fn(),
}))

import prisma from '@/lib/db/prisma'
import { findDecisionPollCandidates, getPollingHistoryForMeeting } from '@/lib/tasks/pollDecisions'
import { getPollingStats } from '@/lib/tasks/pollingStats'
import { countDecisionsOwedReading } from '@/lib/db/decisions'
import { getPollableMeetingDateRange } from '@/lib/tasks/pollDecisionsBackoff'
import { resetDatabase } from '../helpers/test-db'
import { createAdministrativeBody, createCity, createMeeting, createSubject, createTaskStatus } from '../helpers/factories'

describe('findDecisionPollCandidates', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    /** A meeting inside the pollable window, with one undecided agenda item. */
    async function pollableMeeting(id: string, data: Parameters<typeof createMeeting>[1]) {
        const { gte, lte } = getPollableMeetingDateRange()
        const dateTime = new Date((gte.getTime() + lte.getTime()) / 2)
        const meeting = await createMeeting('c1', { id, dateTime, ...data })
        await createSubject(meeting.id, 'c1', { agendaItemIndex: 1 })
        return meeting
    }

    test('skips λογοδοσία by the kind, not by the name', async () => {
        await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const council = await createAdministrativeBody('c1', { type: 'council' })
        const administrativeBodyId = council.id

        await pollableMeeting('unknown', { name: 'Δημοτικό Συμβούλιο 12/03/2026', kind: null, administrativeBodyId })
        await pollableMeeting('regular', { name: 'Δημοτικό Συμβούλιο 12/03/2026', kind: 'ordinary', administrativeBodyId })
        // A record of two meetings keeps a null kind and is polled for its ordinary part.
        await pollableMeeting('combined', { name: 'Λογοδοσία και Δημοτικό Συμβούλιο 04/02/26', kind: null, administrativeBodyId })
        await pollableMeeting('logodosia', { name: 'Δημοτικό Συμβούλιο 25/06/2026', kind: 'accountability', administrativeBodyId })

        const ids = (await findDecisionPollCandidates()).map((m) => m.id).sort()
        expect(ids).toEqual(['combined', 'regular', 'unknown'])
    })

    test('skips every meeting that takes no decisions, and its later parts', async () => {
        await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const council = await createAdministrativeBody('c1', { type: 'council' })
        const administrativeBodyId = council.id
        const { gte } = getPollableMeetingDateRange()
        const day = 24 * 60 * 60 * 1000

        await pollableMeeting('apologismos', { name: null, kind: 'activityReport', administrativeBodyId })
        await pollableMeeting('budget', { name: null, kind: 'budget', administrativeBodyId })
        await pollableMeeting('special', { name: null, kind: 'special', administrativeBodyId })
        await pollableMeeting('financial', { name: null, kind: 'financialAccounts', administrativeBodyId })
        const first = await createMeeting('c1', { id: 'logodosia-1', dateTime: new Date(gte.getTime() + day), kind: 'accountability', administrativeBodyId })
        const part = await createMeeting('c1', { id: 'logodosia-2', dateTime: new Date(gte.getTime() + 2 * day), kind: null, continuationOfId: first.id, administrativeBodyId })
        await createSubject(part.id, 'c1', { agendaItemIndex: 1 })
        const regular = await createMeeting('c1', { id: 'regular-1', dateTime: new Date(gte.getTime() + day), kind: 'ordinary', administrativeBodyId })
        const regularPart = await createMeeting('c1', { id: 'regular-2', dateTime: new Date(gte.getTime() + 2 * day), kind: null, continuationOfId: regular.id, administrativeBodyId })
        await createSubject(regularPart.id, 'c1', { agendaItemIndex: 1 })

        const ids = (await findDecisionPollCandidates()).map((m) => m.id).sort()
        expect(ids).toEqual(['budget', 'financial', 'regular-2', 'special'])
    })

    test('polls only supported cities', async () => {
        for (const status of ['supported', 'pending', 'demo'] as const) {
            const city = await createCity({ id: status, diavgeiaUid: `DIAV-${status}`, status })
            const council = await createAdministrativeBody(city.id, { type: 'council' })
            const { gte, lte } = getPollableMeetingDateRange()
            const meeting = await createMeeting(city.id, { id: `${status}-meeting`, dateTime: new Date((gte.getTime() + lte.getTime()) / 2),
                                                         kind: 'ordinary', administrativeBodyId: council.id })
            await createSubject(meeting.id, city.id, { agendaItemIndex: 1 })
        }

        const ids = (await findDecisionPollCandidates()).map((m) => m.id)
        expect(ids).toEqual(['supported-meeting'])
        // The stats show only meetings that the cron can still poll.
        expect((await getPollingStats()).meetingsStillPolling.map((m) => m.meetingId)).toEqual(['supported-meeting'])

        // After a manual poll, a meeting of a pending city shows no next automatic poll.
        await createTaskStatus('pending-meeting', 'pending', { type: 'pollDecisions', status: 'succeeded' })
        await createTaskStatus('supported-meeting', 'supported', { type: 'pollDecisions', status: 'succeeded' })
        expect(await getPollingHistoryForMeeting('pending', 'pending-meeting')).toMatchObject({
            totalPolls: 1, currentTier: null, nextPollEligible: null,
            currentTierLabel: 'No automatic polls: the city is not supported',
        })
        expect((await getPollingHistoryForMeeting('supported', 'supported-meeting')).currentTier).toEqual({ kind: 'everyRun' })
    })

    test('takes a fully linked meeting only when a decision has no reading and the body has conventions', async () => {
        await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const withConventions = (await createAdministrativeBody('c1', { type: 'council', decisionConventions: { version: 1 } })).id
        const withoutConventions = (await createAdministrativeBody('c1', { type: 'committee' })).id
        const reading = { extraction: { subjectId: 's' }, extractorVersion: '4' }

        /** A meeting whose items are all linked: one read decision, and a second as given. */
        async function linkedMeeting(id: string, administrativeBodyId: string, second: { extraction?: object; extractorVersion?: string }, subject: { withdrawn?: boolean } = {}) {
            await pollableMeeting(id, { administrativeBodyId, kind: 'ordinary' })
            await createSubject(id, 'c1', { agendaItemIndex: 2, ...subject })
            const subjects = await prisma.subject.findMany({ where: { councilMeetingId: id }, orderBy: { agendaItemIndex: 'asc' } })
            await prisma.decision.create({ data: { subjectId: subjects[0].id, pdfUrl: 'https://example.com/1.pdf', ...reading } })
            await prisma.decision.create({ data: { subjectId: subjects[1].id, pdfUrl: 'https://example.com/2.pdf', ...second } })
        }

        await linkedMeeting('unread', withConventions, {})
        await linkedMeeting('read', withConventions, reading)
        await linkedMeeting('old-version', withConventions, { ...reading, extractorVersion: '3' })
        await linkedMeeting('unread-withdrawn', withConventions, {}, { withdrawn: true })
        await linkedMeeting('unread-no-conventions', withoutConventions, {})
        // Still polled for its undecided subject, with or without conventions.
        await pollableMeeting('undecided', { administrativeBodyId: withoutConventions, kind: 'ordinary' })

        const ids = (await findDecisionPollCandidates()).map((m) => m.id).sort()
        expect(ids).toEqual(['undecided', 'unread'])

        // The office's entry with no document (issue 1029) waits for the document, and nobody owes its reading
        await linkedMeeting('entry', withConventions, {})
        await prisma.decision.updateMany({ where: { subject: { councilMeetingId: 'entry' }, extractorVersion: null }, data: { pdfUrl: null, enteredByOffice: true } })
        expect((await findDecisionPollCandidates()).map((m) => m.id).sort()).toEqual(['entry', 'undecided', 'unread'])
        expect(await countDecisionsOwedReading('c1', 'entry')).toBe(0)

        // What the poll's alert counts: the same decisions, meeting by meeting
        const owed = (meetingId: string) => countDecisionsOwedReading('c1', meetingId)
        expect(await Promise.all(['unread', 'read', 'old-version', 'unread-withdrawn', 'unread-no-conventions', 'undecided'].map(owed)))
            .toEqual([1, 0, 0, 0, 0, 0])

        // A meeting id is unique only inside its city: the same id of another city adds nothing
        await createCity({ id: 'c2', diavgeiaUid: 'DIAV-2', status: 'supported' })
        const otherBody = await createAdministrativeBody('c2', { type: 'council', decisionConventions: { version: 1 } })
        await createMeeting('c2', { id: 'read', administrativeBodyId: otherBody.id })
        const other = await createSubject('read', 'c2', { agendaItemIndex: 1 })
        await prisma.decision.create({ data: { subjectId: other.id, pdfUrl: 'https://example.com/3.pdf' } })
        expect(await owed('read')).toBe(0)
    })

    test('keeps a meeting whose name is null', async () => {
        await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const council = await createAdministrativeBody('c1', { type: 'council' })
        const administrativeBodyId = council.id

        // The SQL null trap: `NOT (name LIKE …)` is not true for a null name,
        // so a filter on the name would drop both derived-name meetings.
        await pollableMeeting('derived-unknown', { name: null, name_en: null, kind: null, administrativeBodyId })
        await pollableMeeting('derived-regular', { name: null, name_en: null, kind: 'ordinary', administrativeBodyId })
        await pollableMeeting('derived-logodosia', { name: null, name_en: null, kind: 'accountability', administrativeBodyId })

        const ids = (await findDecisionPollCandidates()).map((m) => m.id).sort()
        expect(ids).toEqual(['derived-regular', 'derived-unknown'])
    })
})
