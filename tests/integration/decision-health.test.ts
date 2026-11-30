/** @jest-environment node */

// Mock modules with JSX templates that can't be parsed with jsx: "preserve"
jest.mock('@/lib/tasks/generateHighlight', () => ({
    handleGenerateHighlightResult: jest.fn(),
}))

jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: jest.fn(),
    isUserAuthorizedToEdit: jest.fn().mockResolvedValue(true),
}))

import prisma from '@/lib/db/prisma'
import { getDecisionHealth, cityState } from '@/lib/db/decisionHealth'
import { getCityDecisionDetail } from '@/lib/db/decisionHealthDetail'
import {
    applyCandidateConflictResolution, getConflictingCandidates, getUnresolvedCandidatesForMeeting,
} from '@/lib/db/decisionCandidates'
import { getPollingStats } from '@/lib/tasks/pollingStats'
import { AWAITING_DECISIONS_MEETING_WHERE } from '@/lib/db/decisionEligibility'
import { meetingPageQueues } from '@/components/meetings/decisions/candidates'
import { resetDatabase } from '../helpers/test-db'
import {
    createAdministrativeBody,
    createCity,
    createMeeting,
    createSubject,
    createTaskStatus,
} from '../helpers/factories'

describe('getDecisionHealth', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('aggregates coverage, triage queues, unplaceable orphans and taxonomy for one city', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const meeting = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })

        // Two eligible subjects; one linked.
        const linked = await createSubject(meeting.id, city.id, { name: 'Linked', agendaItemIndex: 1 })
        await createSubject(meeting.id, city.id, { name: 'Unlinked', agendaItemIndex: 2 })
        // What the pipeline before task v4 left: an excerpt, and a reading the minutes cannot use.
        await prisma.decision.create({
            data: {
                subjectId: linked.id, ada: 'ADA-L', pdfUrl: 'https://example.com/l.pdf',
                excerpt: 'text', extraction: {}, extractorVersion: '3',
            },
        })

        // The meeting was polled successfully.
        await createTaskStatus(meeting.id, city.id, { type: 'pollDecisions', status: 'succeeded' })

        // One read, unassigned candidate filed to the meeting (unplaced triage work,
        // and the reason the unlinked subject classifies as candidatesUnmatched).
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-U', pdfUrl: 'https://example.com/u.pdf',
                readStatus: 'ok', councilMeetingId: meeting.id,
                meetingDate: new Date('2025-01-10T00:00:00Z'),
            },
        })

        // One read orphan declaring a session far from any meeting we hold.
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-O', pdfUrl: 'https://example.com/o.pdf',
                readStatus: 'ok', meetingDate: new Date('2024-06-01T00:00:00Z'),
            },
        })

        const rows = await getDecisionHealth(null, 'c1')
        expect(rows).toHaveLength(1)
        const c = rows[0]
        expect(c.inScope).toBe(true)
        expect(c.meetings).toBe(1)
        expect(c.polledMeetings).toBe(1)
        expect(c.eligibleSubjects).toBe(2)
        expect(c.linkedSubjects).toBe(1)
        expect(c.failedMeetings).toBe(0)
        expect(c.unplacedCandidates).toBe(1)
        expect(c.unplaceable).toEqual({ sameDayOtherBody: 0, nearbySessionMissing: 0, sessionUnknown: 1, total: 1 })
        expect(c.unmatchedTaxonomy).toEqual({ notProcessed: 0, candidatesUnmatched: 1, nothingFetched: 0, duplicateSubject: 0 })
        // An excerpt and a v3 reading are not a reading that states facts: no content link.
        expect(c.contentLinks).toBe(0)
        expect(cityState(c)).toBe('needsTriage')
    })

    test('an entered item without a document is no duplicate of itself; the twin of a withdrawn item with a document is one', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const meeting = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        const entered = await createSubject(meeting.id, city.id, { name: 'Entered', agendaItemIndex: 1 })
        await prisma.decision.create({ data: { subjectId: entered.id, enteredByOffice: true, decisionNumber: '7/2025' } })

        const [before] = await getDecisionHealth(null, 'c1')
        expect(before.eligibleSubjects).toBe(1)
        expect(before.unmatchedTaxonomy).toEqual({ notProcessed: 1, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0 })

        const withdrawn = await createSubject(meeting.id, city.id, { name: 'Twin', agendaItemIndex: 2 })
        await prisma.subject.update({ where: { id: withdrawn.id }, data: { withdrawn: true } })
        await prisma.decision.create({ data: { subjectId: withdrawn.id, ada: 'ADA-W', pdfUrl: 'https://example.com/w.pdf' } })
        await createSubject(meeting.id, city.id, { name: 'Twin', agendaItemIndex: 3 })

        const [after] = await getDecisionHealth(null, 'c1')
        expect(after.eligibleSubjects).toBe(2)
        expect(after.unmatchedTaxonomy).toEqual({ notProcessed: 1, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 1 })
    })

    test('a city without a diavgeiaUid reports out of scope, and a failed latest poll blocks', async () => {
        const city = await createCity({ id: 'c2', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const meeting = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        await createSubject(meeting.id, city.id, { name: 'S', agendaItemIndex: 1 })
        // An old success superseded by a failure: the meeting counts as failed.
        await createTaskStatus(meeting.id, city.id, {
            type: 'pollDecisions', status: 'succeeded', createdAt: new Date('2025-01-11T00:00:00Z'),
        })
        await createTaskStatus(meeting.id, city.id, {
            type: 'pollDecisions', status: 'failed', createdAt: new Date('2025-01-12T00:00:00Z'),
        })

        const rows = await getDecisionHealth(null, 'c2')
        expect(rows).toHaveLength(1)
        expect(rows[0].inScope).toBe(false)
        expect(rows[0].failedMeetings).toBe(1)
        expect(cityState(rows[0])).toBe('outOfScope')
    })
})

describe('coverage window', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('a future meeting with an imported agenda never counts', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const past = await createMeeting(city.id, {
            id: 'm-past', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        await createSubject(past.id, city.id, { name: 'P', agendaItemIndex: 1 })
        // Agenda imported ahead of a session that has not happened yet.
        const future = await createMeeting(city.id, {
            id: 'm-future', administrativeBodyId: body.id,
            dateTime: new Date(Date.now() + 7 * 86400_000),
        })
        await createSubject(future.id, city.id, { name: 'F', agendaItemIndex: 1 })

        const rows = await getDecisionHealth(null, 'c1')
        expect(rows[0].meetings).toBe(1)
        expect(rows[0].eligibleSubjects).toBe(1)
    })

    test('a postponed or cancelled meeting never counts: it had no decisions to take', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, { notificationBehavior: 'NOTIFICATIONS_DISABLED' })
        const dateTime = new Date('2025-01-10T10:00:00Z')
        for (const scheduleStatus of ['scheduled', 'postponed', 'cancelled'] as const) {
            const meeting = await createMeeting(city.id, { id: `m-${scheduleStatus}`, administrativeBodyId: body.id, dateTime, scheduleStatus })
            await createSubject(meeting.id, city.id, { name: scheduleStatus, agendaItemIndex: 1 })
        }

        const rows = await getDecisionHealth(null, 'c1')
        expect(rows[0].meetings).toBe(1)
        expect(rows[0].eligibleSubjects).toBe(1)
        // Only the meeting that took place has a gap, so only it is on the worklist.
        const detail = await getCityDecisionDetail('c1')
        expect(detail.meetings.map(m => m.id)).toEqual(['m-scheduled'])
    })
})

describe('recent coverage', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('reads the newest five mature sessions, not the whole record', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        // Six mature sessions, newest first. The oldest is the only linked one,
        // so the all-time ratio and the recent ratio must disagree.
        for (let i = 0; i < 6; i++) {
            const m = await createMeeting(city.id, {
                id: `m${i}`, administrativeBodyId: body.id,
                dateTime: new Date(Date.now() - (40 + i * 10) * 86400_000),
            })
            const subject = await createSubject(m.id, city.id, { name: `S${i}`, agendaItemIndex: 1 })
            await createTaskStatus(m.id, city.id, { type: 'pollDecisions', status: 'succeeded' })
            if (i === 5) {
                await prisma.decision.create({
                    data: { subjectId: subject.id, ada: `ADA-${i}`, pdfUrl: 'https://example.com/d.pdf' },
                })
            }
        }

        const [row] = await getDecisionHealth(null, city.id)
        expect(row.eligibleSubjects).toBe(6)
        expect(row.linkedSubjects).toBe(1)
        expect(row.recent.meetings).toBe(5)
        expect(row.recent.eligibleSubjects).toBe(5)
        expect(row.recent.linkedSubjects).toBe(0)
        expect(row.bodies[0].recent.eligibleSubjects).toBe(5)
    })

    test('each body reads its own newest sessions, not the city\'s', async () => {
        const city = await createCity({ id: 'c3', diavgeiaUid: 'DIAV-3', status: 'supported' })
        const council = await createAdministrativeBody(city.id, {
            id: 'b-busy', name: 'Δημοτικό Συμβούλιο', type: 'council', notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const committee = await createAdministrativeBody(city.id, {
            id: 'b-quiet', name: 'Δημοτική Επιτροπή', type: 'committee', notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        // The council holds the city's five newest sessions, none linked. The
        // committee's two sessions are older and both linked, so they never
        // reach the city's recent reading but make up the committee's own.
        for (let i = 0; i < 5; i++) {
            const m = await createMeeting(city.id, {
                id: `busy${i}`, administrativeBodyId: council.id,
                dateTime: new Date(Date.now() - (40 + i) * 86400_000),
            })
            await createSubject(m.id, city.id, { name: `B${i}`, agendaItemIndex: 1 })
        }
        for (let i = 0; i < 2; i++) {
            const m = await createMeeting(city.id, {
                id: `quiet${i}`, administrativeBodyId: committee.id,
                dateTime: new Date(Date.now() - (90 + i) * 86400_000),
            })
            const subject = await createSubject(m.id, city.id, { name: `Q${i}`, agendaItemIndex: 1 })
            await prisma.decision.create({
                data: { subjectId: subject.id, ada: `ADA-Q${i}`, pdfUrl: 'https://example.com/q.pdf' },
            })
        }

        const [row] = await getDecisionHealth(null, city.id)
        const quiet = row.bodies.find(b => b.body?.id === 'b-quiet')!
        expect(row.recent.linkedSubjects).toBe(0)
        expect(quiet.recent.meetings).toBe(2)
        expect(quiet.recent.linkedSubjects).toBe(2)
    })

    test('an immature session never reaches the recent reading', async () => {
        const city = await createCity({ id: 'c2', diavgeiaUid: 'DIAV-2', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const mature = await createMeeting(city.id, {
            id: 'm-mature', administrativeBodyId: body.id,
            dateTime: new Date(Date.now() - 60 * 86400_000),
        })
        const linked = await createSubject(mature.id, city.id, { name: 'S', agendaItemIndex: 1 })
        await prisma.decision.create({
            data: { subjectId: linked.id, ada: 'ADA-M', pdfUrl: 'https://example.com/m.pdf' },
        })
        const fresh = await createMeeting(city.id, {
            id: 'm-fresh', administrativeBodyId: body.id,
            dateTime: new Date(Date.now() - 3 * 86400_000),
        })
        await createSubject(fresh.id, city.id, { name: 'F', agendaItemIndex: 1 })

        const [row] = await getDecisionHealth(null, city.id)
        expect(row.recent.meetings).toBe(1)
        expect(row.recent.eligibleSubjects).toBe(1)
        expect(row.recent.linkedSubjects).toBe(1)
    })
})

describe('queue visibility', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('a city with pending work stays visible when every meeting is too recent to measure', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        // Held five days ago: its decisions are not published yet, so coverage
        // must not measure it. The document waiting on it is still work.
        const fresh = await createMeeting(city.id, {
            id: 'm-fresh', administrativeBodyId: body.id,
            dateTime: new Date(Date.now() - 5 * 86400_000),
        })
        await createSubject(fresh.id, city.id, { name: 'S', agendaItemIndex: 1 })
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-Q', pdfUrl: 'https://example.com/q.pdf',
                readStatus: 'ok', councilMeetingId: fresh.id,
                meetingDate: new Date(Date.now() - 5 * 86400_000),
            },
        })

        const rows = await getDecisionHealth(null, 'c1')
        expect(rows).toHaveLength(1)
        expect(rows[0].eligibleSubjects).toBe(0)
        expect(rows[0].unplacedCandidates).toBe(1)
        expect(cityState(rows[0])).toBe('needsTriage')
    })
})

describe('conflict detection', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    // The health rollup counts the list getConflictingCandidates returns, so
    // the pin is on the detection semantics: a suggested claim against a held
    // ADA is a conflict, and a backing row that disagrees with its own
    // decision is a counter-proposal — not every suggestion is a conflict.
    test('finds the plain conflict and the counter-proposal, and the rollup surfaces both', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const meeting = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        const a = await createSubject(meeting.id, city.id, { name: 'A', agendaItemIndex: 1 })
        // B sits on another meeting: a claim is filed under the claimant's meeting.
        const claimantMeeting = await createMeeting(city.id, {
            id: 'm2', administrativeBodyId: body.id, dateTime: new Date('2025-01-17T10:00:00Z'),
        })
        const b = await createSubject(claimantMeeting.id, city.id, { name: 'B', agendaItemIndex: 1 })
        const c = await createSubject(meeting.id, city.id, { name: 'C', agendaItemIndex: 3 })
        const d = await createSubject(meeting.id, city.id, { name: 'D', agendaItemIndex: 4 })

        // Counter-proposal: A holds ADA-X, its backing row claims B.
        const held = await prisma.decision.create({
            data: { subjectId: a.id, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf' },
        })
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf',
                readStatus: 'unread', councilMeetingId: meeting.id, decisionId: held.id,
                subjectId: b.id, confidence: 0.8,
            },
        })
        // Plain conflict: D holds ADA-Y; an unassigned candidate claims C.
        await prisma.decision.create({
            data: { subjectId: d.id, ada: 'ADA-Y', pdfUrl: 'https://example.com/y.pdf' },
        })
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-Y', pdfUrl: 'https://example.com/y.pdf',
                readStatus: 'ok', councilMeetingId: meeting.id, subjectId: c.id, confidence: 0.7,
            },
        })

        const fetched = await getConflictingCandidates({ cityId: 'c1' })
        expect(fetched).toHaveLength(2)
        const byAda = new Map(fetched.map(f => [f.ada, f]))
        // The counter-proposal: A's backing row claims B, away from its own decision.
        expect(byAda.get('ADA-X')!.claimingSubject.id).toBe(b.id)
        expect(byAda.get('ADA-X')!.existingDecision!.currentSubject.id).toBe(a.id)
        // The plain conflict: an unassigned candidate claims C against D's decision.
        expect(byAda.get('ADA-Y')!.claimingSubject.id).toBe(c.id)
        expect(byAda.get('ADA-Y')!.existingDecision!.currentSubject.id).toBe(d.id)

        const rows = await getDecisionHealth(null, 'c1')
        expect(rows[0].conflicts).toBe(2)

        // The counter-proposal sits on an assigned row, which the meeting page
        // never loads: the overview lists it on the claimant's meeting, resolvable.
        const detail = await getCityDecisionDetail('c1')
        const conflictsOf = (id: string) => detail.meetings.find(m => m.id === id)!.conflictDocuments
            .map(cf => [cf.document.ada, cf.claim?.claimingSubject.id])
        expect(conflictsOf('m1')).toEqual([['ADA-Y', c.id]])
        expect(conflictsOf('m2')).toEqual([['ADA-X', b.id]])
    })

    test('the overview, the conflict list and the poll statistics count the claims of entered items alike', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const meeting = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        // One claim on an unassigned row, one on the backing row of the holder.
        for (const [i, assigned] of [[0, false], [1, true]] as const) {
            const holder = await createSubject(meeting.id, city.id, { name: `Holder ${i}`, agendaItemIndex: 2 * i + 1 })
            const claimant = await createSubject(meeting.id, city.id, { name: `Claimant ${i}`, agendaItemIndex: 2 * i + 2 })
            const document = { ada: `ADA-${i}`, pdfUrl: `https://example.com/${i}.pdf` }
            const held = await prisma.decision.create({ data: { subjectId: holder.id, ...document } })
            await prisma.decision.create({ data: { subjectId: claimant.id, enteredByOffice: true } })
            await prisma.decisionCandidate.create({
                data: {
                    cityId: city.id, ...document, readStatus: 'ok', councilMeetingId: meeting.id,
                    subjectId: claimant.id, decisionId: assigned ? held.id : null,
                },
            })
        }

        const adas = ['ADA-0', 'ADA-1']
        expect((await getConflictingCandidates({ cityId: 'c1' })).map(c => c.ada).sort()).toEqual(adas)
        expect((await getPollingStats()).conflicts.map(c => c.ada).sort()).toEqual(adas)
        expect((await getDecisionHealth(null, 'c1'))[0].conflicts).toBe(2)
        // Each conflict of the overview carries the claim that its reassign button takes.
        const detail = await getCityDecisionDetail('c1')
        expect(detail.meetings.flatMap(m => m.conflictDocuments).map(c => c.claim?.ada).sort()).toEqual(adas)
    })
})

describe('waiting documents per meeting', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('the overview counts a meeting as its decisions page does, and the city sums the rows', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const body = await createAdministrativeBody(city.id, { notificationBehavior: 'NOTIFICATIONS_DISABLED' })
        const meeting = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        const holder = await createSubject(meeting.id, city.id, { name: 'A', agendaItemIndex: 1 })
        const open = await createSubject(meeting.id, city.id, { name: 'B', agendaItemIndex: 2 })
        const claimed = await createSubject(meeting.id, city.id, { name: 'C', agendaItemIndex: 3 })
        const otherHolder = await createSubject(meeting.id, city.id, { name: 'D', agendaItemIndex: 4 })
        const linkedByHand = await createSubject(meeting.id, city.id, { name: 'E', agendaItemIndex: 5 })
        // The page lists a withdrawn subject, and never a before-agenda one; the overview's facts hold neither.
        const withdrawn = await createSubject(meeting.id, city.id, { name: 'F', agendaItemIndex: 6, withdrawn: true })
        const beforeAgenda = await createSubject(meeting.id, city.id, { name: 'G', agendaItemIndex: 0, nonAgendaReason: 'beforeAgenda' })
        await prisma.decision.create({ data: { subjectId: holder.id, ada: 'ADA-A', pdfUrl: 'https://example.com/a.pdf' } })
        await prisma.decision.create({ data: { subjectId: otherHolder.id, ada: 'ADA-B', pdfUrl: 'https://example.com/b.pdf' } })
        await prisma.decision.create({ data: { subjectId: linkedByHand.id, ada: 'ADA-S', pdfUrl: 'https://example.com/s.pdf' } })

        const doc = (ada: string, day: number, data: { subjectId?: string; readStatus?: string; dismissedAt?: Date } = {}) =>
            prisma.decisionCandidate.create({
                data: {
                    cityId: city.id, councilMeetingId: meeting.id, ada, pdfUrl: `https://example.com/${ada}.pdf`,
                    readStatus: 'ok', publishDate: new Date(`2025-01-${String(day).padStart(2, '0')}T12:00:00Z`), ...data,
                },
            })
        await doc('ADA-P1', 11, { subjectId: open.id })     // proposes itself on B: the overview counts it as unplaced
        await doc('ADA-P2', 12, { subjectId: open.id })     // B is taken by P1: waits in the tray
        await doc('ADA-U', 13, { readStatus: 'unread' })    // never read: still waits
        await doc('ADA-A', 14, { subjectId: claimed.id })   // A holds ADA-A and C claims it: a resolvable conflict
        await doc('ADA-B', 15)                              // D holds ADA-B, no claimant: a view-only conflict
        await doc('ADA-D', 16, { dismissedAt: new Date() }) // dismissed: gone
        await doc('ADA-N', 17, { readStatus: 'not_a_decision' })
        await doc('ADA-S', 18, { subjectId: linkedByHand.id }) // E holds its own ADA, linked by hand: a stale claim, not a conflict
        await doc('ADA-W', 19, { subjectId: withdrawn.id })    // F never takes a decision: waits in the tray
        await doc('ADA-G', 20, { subjectId: beforeAgenda.id }) // G is not on the record: waits in the tray

        // A Λογοδοσία meeting takes no decisions, but a document filed to it still waits.
        const logodosia = await createMeeting(city.id, {
            id: 'm-lg', administrativeBodyId: body.id, kind: 'accountability', dateTime: new Date('2025-02-01T10:00:00Z'),
        })
        await prisma.decisionCandidate.create({
            data: { cityId: city.id, councilMeetingId: logodosia.id, ada: 'ADA-LG', pdfUrl: 'https://example.com/lg.pdf', readStatus: 'ok' },
        })

        // The meeting page's own count, as MeetingDecisionsPage computes it.
        const candidates = await getUnresolvedCandidatesForMeeting(city.id, meeting.id)
        const subjects = await prisma.subject.findMany({ where: { councilMeetingId: meeting.id }, include: { decision: true } })
        const page = meetingPageQueues(candidates, subjects, id => subjects.some(s => s.id === id && s.decision !== null))

        const detail = await getCityDecisionDetail(city.id)
        const row = detail.meetings.find(m => m.id === meeting.id)!
        // The page's routing, pinned: equal sums alone hide a document that
        // moves from a proposal to the tray, or from the tray to a conflict.
        expect(page.conflicts.map(c => [c.holderId, c.candidate.ada])).toEqual([[holder.id, 'ADA-A'], [otherHolder.id, 'ADA-B']])
        expect([...page.proposalBySubject.entries()].map(([subjectId, c]) => [subjectId, c.ada])).toEqual([[open.id, 'ADA-P1']])
        expect(page.unplaced.map(c => c.ada)).toEqual(['ADA-P2', 'ADA-U', 'ADA-S', 'ADA-W', 'ADA-G'])
        // Same conflicts as the page; unplaced is the page's tray plus its proposals.
        expect(row.conflictDocuments.map(cf => cf.document.id)).toEqual(page.conflicts.map(c => c.candidate.id))
        expect(row.unplacedDocuments.map(d => d.id).sort())
            .toEqual([...page.unplaced, ...page.proposalBySubject.values()].map(c => c.id).sort())
        expect([row.conflicts, row.unplaced]).toEqual([page.conflicts.length, page.unplaced.length + page.proposalBySubject.size])
        expect([row.conflicts, row.unplaced]).toEqual([2, 6])
        expect(row.conflictDocuments.map(cf => [cf.document.ada, cf.holder.subjectId, cf.claim?.claimingSubject.id ?? null]))
            .toEqual([['ADA-A', holder.id, claimed.id], ['ADA-B', otherHolder.id, null]])

        const lg = detail.meetings.find(m => m.id === logodosia.id)!
        expect(lg.coverage).toBe('notCounted')
        expect(lg.unplaced).toBe(1)

        const [cityRow] = await getDecisionHealth(null, city.id)
        const sum = (f: (m: typeof row) => number) => detail.meetings.reduce((n, m) => n + f(m), 0)
        expect(cityRow.unplacedCandidates).toBe(sum(m => m.unplaced))
        expect(cityRow.conflicts).toBe(sum(m => m.conflicts))
        expect([cityRow.unplacedCandidates, cityRow.conflicts]).toEqual([7, 2])
        expect(cityRow.bodies[0].unplacedCandidates).toBe(7)
    })

    test('a holder in another city makes a conflict here, as it does on the meeting page', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const meeting = await createMeeting(city.id, { id: 'm1', dateTime: new Date('2025-01-10T10:00:00Z') })
        await createSubject(meeting.id, city.id, { name: 'A', agendaItemIndex: 1 })
        await prisma.decisionCandidate.create({
            data: { cityId: city.id, councilMeetingId: meeting.id, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf', readStatus: 'ok' },
        })
        const other = await createCity({ id: 'c2', diavgeiaUid: 'DIAV-2', status: 'supported' })
        const otherMeeting = await createMeeting(other.id, { id: 'm2', dateTime: new Date('2025-01-10T10:00:00Z') })
        const otherSubject = await createSubject(otherMeeting.id, other.id, { name: 'Z', agendaItemIndex: 1 })
        await prisma.decision.create({ data: { subjectId: otherSubject.id, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf' } })

        const page = await getUnresolvedCandidatesForMeeting(city.id, meeting.id)
        expect(page[0].conflict?.subjectId).toBe(otherSubject.id)

        const [row] = (await getCityDecisionDetail(city.id)).meetings
        expect([row.conflicts, row.unplaced]).toEqual([1, 0])
        expect(row.conflictDocuments[0].holder).toMatchObject({ subjectId: otherSubject.id, cityId: other.id, councilMeetingId: otherMeeting.id })
        expect((await getDecisionHealth(null, city.id))[0].conflicts).toBe(1)
        expect((await getDecisionHealth(null)).find(r => r.cityId === city.id)!.conflicts).toBe(1)
    })

    test('a read document filed to a deleted meeting counts as a decision without a meeting', async () => {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const meeting = await createMeeting(city.id, { id: 'm1', dateTime: new Date('2025-01-10T10:00:00Z') })
        await createSubject(meeting.id, city.id, { name: 'A', agendaItemIndex: 1 })
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, councilMeetingId: 'deleted', ada: 'ADA-G', pdfUrl: 'https://example.com/g.pdf',
                readStatus: 'ok', meetingDate: new Date('2025-03-01T00:00:00Z'),
            },
        })
        const [row] = await getDecisionHealth(null, city.id)
        expect([row.unplacedCandidates, row.unplaceable.total]).toEqual([0, 1])
        const detail = await getCityDecisionDetail(city.id)
        expect(detail.missingSessions.flatMap(g => g.documents.map(d => d.ada))).toEqual(['ADA-G'])
    })
})

describe('applyCandidateConflictResolution outcomes', () => {
    let cityId: string
    let meetingId: string

    beforeEach(async () => {
        await resetDatabase(prisma)
        const city = await createCity({ id: 'c1', status: 'supported' })
        cityId = city.id
        const body = await createAdministrativeBody(cityId, {
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        meetingId = (await createMeeting(cityId, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })).id
    })

    test('reassign of a counter-proposal downgrades to a restore when the claimant already holds a decision', async () => {
        const subjectA = await createSubject(meetingId, cityId, { name: 'A', agendaItemIndex: 1 })
        const subjectB = await createSubject(meetingId, cityId, { name: 'B', agendaItemIndex: 2 })
        const held = await prisma.decision.create({
            data: { subjectId: subjectA.id, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf' },
        })
        // The claimant already has its own decision — a move would collide.
        await prisma.decision.create({
            data: { subjectId: subjectB.id, ada: 'ADA-Y', pdfUrl: 'https://example.com/y.pdf' },
        })
        const row = await prisma.decisionCandidate.create({
            data: {
                cityId, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf',
                readStatus: 'unread', councilMeetingId: meetingId, decisionId: held.id,
                subjectId: subjectB.id, confidence: 0.8, reasoning: 'counter',
            },
        })

        const outcome = await applyCandidateConflictResolution(row.id, 'reassign')

        expect(outcome).toBe('dismissed')
        const after = await prisma.decisionCandidate.findUnique({ where: { id: row.id } })
        // The counter-proposal is rejected by restoring the backing row, not by dismissal.
        expect(after!.subjectId).toBe(subjectA.id)
        expect(after!.dismissedAt).toBeNull()
        expect(after!.decisionId).toBe(held.id)
        expect(await prisma.decision.count()).toBe(2)
    })

    test('a backing row that agrees with its decision is already resolved: noop', async () => {
        const subjectA = await createSubject(meetingId, cityId, { name: 'A', agendaItemIndex: 1 })
        const held = await prisma.decision.create({
            data: { subjectId: subjectA.id, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf' },
        })
        const row = await prisma.decisionCandidate.create({
            data: {
                cityId, ada: 'ADA-X', pdfUrl: 'https://example.com/x.pdf',
                readStatus: 'unread', councilMeetingId: meetingId, decisionId: held.id,
                subjectId: subjectA.id,
            },
        })

        expect(await applyCandidateConflictResolution(row.id, 'reassign')).toBe('noop')
        const after = await prisma.decisionCandidate.findUnique({ where: { id: row.id } })
        expect(after!.subjectId).toBe(subjectA.id)
        expect(after!.dismissedAt).toBeNull()
    })
})

describe('city scope', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('a demo city is not on the overview, even with a Diavgeia organization and eligible subjects', async () => {
        const city = await createCity({ id: 'c-demo', diavgeiaUid: 'DIAV-D', status: 'demo' })
        const body = await createAdministrativeBody(city.id, { notificationBehavior: 'NOTIFICATIONS_DISABLED' })
        const m = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        await createSubject(m.id, city.id, { name: 'S', agendaItemIndex: 1 })
        expect(await getDecisionHealth(null)).toEqual([])
        expect(await getDecisionHealth(null, city.id)).toEqual([])
    })
})

describe('per-body breakdown', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    async function seedCityWithBodies() {
        const city = await createCity({ id: 'c1', diavgeiaUid: 'DIAV-1', status: 'supported' })
        const council = await createAdministrativeBody(city.id, {
            id: 'b-council', name: 'Δημοτικό Συμβούλιο', type: 'council', diavgeiaUnitIds: ['81689'],
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const committee = await createAdministrativeBody(city.id, {
            id: 'b-committee', name: 'Δημοτική Επιτροπή', type: 'committee',
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        // A community that never met: it must still appear, with zero coverage.
        await createAdministrativeBody(city.id, {
            id: 'b-community', name: '1η Κοινότητα', type: 'community',
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })

        const m1 = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: council.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        const linked = await createSubject(m1.id, city.id, { name: 'L', agendaItemIndex: 1 })
        await createSubject(m1.id, city.id, { name: 'U', agendaItemIndex: 2 })
        await prisma.decision.create({
            data: { subjectId: linked.id, ada: 'ADA-L', pdfUrl: 'https://example.com/l.pdf', extraction: {}, extractorVersion: '4' },
        })
        await createTaskStatus(m1.id, city.id, { type: 'pollDecisions', status: 'succeeded' })

        // One read, unassigned candidate filed to the council meeting: unplaced work of that body.
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-U1', pdfUrl: 'https://example.com/u1.pdf',
                readStatus: 'ok', councilMeetingId: m1.id,
                meetingDate: new Date('2025-01-10T00:00:00Z'),
            },
        })

        const m2 = await createMeeting(city.id, {
            id: 'm2', administrativeBodyId: committee.id, dateTime: new Date('2025-01-12T10:00:00Z'),
        })
        await createSubject(m2.id, city.id, { name: 'C', agendaItemIndex: 1 })
        // The committee meeting's latest poll failed: that body is blocked.
        await createTaskStatus(m2.id, city.id, { type: 'pollDecisions', status: 'failed' })

        // A meeting with no administrative body at all.
        const m3 = await createMeeting(city.id, {
            id: 'm3', dateTime: new Date('2025-01-14T10:00:00Z'),
        })
        await createSubject(m3.id, city.id, { name: 'N', agendaItemIndex: 1 })
        return city
    }

    test('one row per body plus the no-body row, in type order, summing to the city', async () => {
        const city = await seedCityWithBodies()
        const [row] = await getDecisionHealth(null, city.id)

        expect(row.diavgeiaUid).toBe('DIAV-1')
        expect(row.bodies.map(b => b.body?.id ?? null)).toEqual(['b-council', 'b-committee', 'b-community', null])
        expect(row.bodies[0].body?.diavgeiaUnitIds).toEqual(['81689'])
        expect(row.bodies[1].body?.diavgeiaUnitIds).toEqual([])

        const sum = (f: (b: typeof row.bodies[number]) => number) => row.bodies.reduce((a, b) => a + f(b), 0)
        expect(sum(b => b.meetings)).toBe(row.meetings)
        expect(sum(b => b.polledMeetings)).toBe(row.polledMeetings)
        expect(sum(b => b.eligibleSubjects)).toBe(row.eligibleSubjects)
        expect(sum(b => b.linkedSubjects)).toBe(row.linkedSubjects)
        expect(sum(b => b.contentLinks)).toBe(row.contentLinks)
        expect(sum(b => b.unmatchedTaxonomy.notProcessed)).toBe(row.unmatchedTaxonomy.notProcessed)
        expect(sum(b => b.unplacedCandidates)).toBe(row.unplacedCandidates)
        expect(sum(b => b.conflicts)).toBe(row.conflicts)
        expect(sum(b => b.failedMeetings)).toBe(row.failedMeetings)
        expect(row.bodies[0]).toMatchObject({ unplacedCandidates: 1, failedMeetings: 0 })
        expect(row.bodies[1]).toMatchObject({ unplacedCandidates: 0, failedMeetings: 1 })

        expect(row.bodies[0]).toMatchObject({ meetings: 1, polledMeetings: 1, eligibleSubjects: 2, linkedSubjects: 1, contentLinks: 1 })
        expect(row.bodies[1]).toMatchObject({ meetings: 1, polledMeetings: 0, eligibleSubjects: 1, linkedSubjects: 0 })
        expect(row.bodies[2]).toMatchObject({ meetings: 0, eligibleSubjects: 0 })
        expect(row.bodies[3]).toMatchObject({ body: null, meetings: 1, eligibleSubjects: 1 })
    })

    // A secondary body publishes no decisions (#829): the poll never asks for
    // them, so the dashboard counts none of its subjects as unlinked, and the
    // body has no row of zeros.
    test('reads the rule of the poll, so a secondary body has no unlinked subject and no row', async () => {
        const city = await seedCityWithBodies()
        const youth = await createAdministrativeBody(city.id, {
            id: 'b-youth', name: 'Δημοτικό Συμβούλιο Νέων', type: 'youthCouncil',
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        expect(youth.tier).toBe('secondary')
        // The rule reads the tier: a youth council set to primary keeps its row.
        await createAdministrativeBody(city.id, {
            id: 'b-youth-primary', name: 'Δημοτικό Συμβούλιο Νέων Β', type: 'youthCouncil', tier: 'primary',
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const m4 = await createMeeting(city.id, {
            id: 'm4', administrativeBodyId: youth.id, dateTime: new Date('2025-01-16T10:00:00Z'),
        })
        await createSubject(m4.id, city.id, { name: 'Y', agendaItemIndex: 1 })

        const awaiting = await prisma.councilMeeting.findMany({ where: { cityId: city.id, ...AWAITING_DECISIONS_MEETING_WHERE }, select: { id: true } })
        expect(awaiting.map(m => m.id)).not.toContain('m4')

        const [row] = await getDecisionHealth(null, city.id)
        expect(row.bodies.map(b => b.body?.id ?? null)).not.toContain('b-youth')
        expect(row.bodies.map(b => b.body?.id ?? null)).toContain('b-youth-primary')
        expect(row).toMatchObject({ meetings: 3, eligibleSubjects: 4 })
        const detail = await getCityDecisionDetail(city.id)
        expect(JSON.stringify(detail)).not.toContain('"m4"')
    })

    test('a body whose only meeting is immature keeps its row and measures nothing', async () => {
        const city = await createCity({ id: 'c-fresh', diavgeiaUid: 'DIAV-F', status: 'supported' })
        const council = await createAdministrativeBody(city.id, {
            id: 'bf-council', name: 'Δημοτικό Συμβούλιο', type: 'council',
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        })
        const fresh = await createMeeting(city.id, {
            id: 'mf1', administrativeBodyId: council.id,
            dateTime: new Date(Date.now() - 5 * 86400_000),
        })
        await createSubject(fresh.id, city.id, { name: 'S', agendaItemIndex: 1 })
        // Queue work keeps the city visible when no meeting is mature enough to measure.
        await prisma.decisionCandidate.create({
            data: {
                cityId: city.id, ada: 'ADA-QF', pdfUrl: 'https://example.com/qf.pdf',
                readStatus: 'ok', councilMeetingId: fresh.id,
                meetingDate: new Date(Date.now() - 5 * 86400_000),
            },
        })
        const [row] = await getDecisionHealth(null, city.id)
        expect(row.eligibleSubjects).toBe(0)
        expect(row.bodies).toHaveLength(1)
        expect(row.bodies.every(b => b.meetings === 0 && b.eligibleSubjects === 0)).toBe(true)
    })

    test('a body-less meeting without eligible subjects earns no no-body row', async () => {
        const city = await createCity({ id: 'c3', diavgeiaUid: 'DIAV-3', status: 'supported' })
        const body = await createAdministrativeBody(city.id, { notificationBehavior: 'NOTIFICATIONS_DISABLED' })
        const m = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        await createSubject(m.id, city.id, { name: 'S', agendaItemIndex: 1 })
        // A presentation: no agenda items, so nothing to poll and nothing to show.
        const talk = await createMeeting(city.id, { id: 'm-talk', dateTime: new Date('2025-01-12T10:00:00Z') })
        await createSubject(talk.id, city.id, { name: 'Slides', agendaItemIndex: null })
        const [row] = await getDecisionHealth(null, city.id)
        expect(row.bodies.map(b => b.body?.id ?? null)).toEqual([body.id])
    })

    test('a city whose meetings all carry a body has no no-body row', async () => {
        const city = await createCity({ id: 'c2', diavgeiaUid: 'DIAV-2', status: 'supported' })
        const body = await createAdministrativeBody(city.id, { notificationBehavior: 'NOTIFICATIONS_DISABLED' })
        const m = await createMeeting(city.id, {
            id: 'm1', administrativeBodyId: body.id, dateTime: new Date('2025-01-10T10:00:00Z'),
        })
        await createSubject(m.id, city.id, { name: 'S', agendaItemIndex: 1 })
        const [row] = await getDecisionHealth(null, city.id)
        expect(row.bodies.map(b => b.body?.id ?? null)).toEqual([body.id])
    })

    test('each meeting row carries its body, and the body rows sum the meeting rows', async () => {
        const city = await seedCityWithBodies()
        // A document on the committee meeting whose ΑΔΑ a council subject holds: a committee conflict.
        await prisma.decisionCandidate.create({
            data: { cityId: city.id, councilMeetingId: 'm2', ada: 'ADA-L', pdfUrl: 'https://example.com/l2.pdf', readStatus: 'ok' },
        })
        const detail = await getCityDecisionDetail(city.id)
        expect(Object.fromEntries(detail.meetings.map(m => [m.id, m.administrativeBodyId])))
            .toEqual({ m1: 'b-council', m2: 'b-committee', m3: null })
        const [row] = await getDecisionHealth(null, city.id)
        for (const b of row.bodies) {
            const meetings = detail.meetings.filter(m => m.administrativeBodyId === (b.body?.id ?? null))
            expect(b.unplacedCandidates).toBe(meetings.reduce((n, m) => n + m.unplaced, 0))
            expect(b.conflicts).toBe(meetings.reduce((n, m) => n + m.conflicts, 0))
            expect(b.failedMeetings).toBe(meetings.filter(m => m.pollFailed).length)
        }
        expect(row.bodies.find(b => b.body?.id === 'b-committee')!.conflicts).toBe(1)
    })
})
