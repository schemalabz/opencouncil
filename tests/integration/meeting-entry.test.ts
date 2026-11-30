/** @jest-environment node */
jest.mock('@/lib/tasks/generateHighlight', () => ({ handleGenerateHighlightResult: jest.fn() }))
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn(), isUserAuthorizedToEdit: jest.fn().mockResolvedValue(true) }))
jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: () => {} }))

import type { VoteType } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { AWAITING_DOCUMENT_SUBJECT_WHERE, DECISION_ELIGIBLE_SUBJECT_WHERE } from '@/lib/db/decisionEligibility'
import { resultKey } from '@/lib/utils/decisionResult'
import { handlePollDecisionsResult } from '@/lib/tasks/pollDecisions'
import { explainMeeting } from '@/lib/derivation'
import { getSummarizeRequestBody, saveSubjectsForMeeting } from '@/lib/db/utils'
import {
    addOutOfAgendaItem, clearItemEntry, removeOutOfAgendaItem, saveAttendance, saveItemEntry, setNoOutOfAgendaItems,
} from '@/lib/db/meetingEntry'
import { assignCandidate } from '@/lib/db/decisionCandidates'
import { deleteDecision } from '@/lib/db/decisions'
import { resetDatabase } from '../helpers/test-db'
import { createAdministrativeBody, createCity, createMeeting, createPerson, createSubject, createTaskStatus, createUser } from '../helpers/factories'
import { makeExtractedDecision, makePollDecisionsMatch, makePollDecisionsResult, makeSubject } from '../helpers/builders'

/**
 * The back office's entry of its Draft Minutes (issue 1029): what it writes,
 * what the derivation makes of it, and what survives a later poll and a
 * re-run of processAgenda or summarize.
 */
describe('the back office entry of the Draft Minutes', () => {
    const cityId = 'zografou'
    const meetingId = 'm1'
    let userId: string
    let bodyId: string
    let a: { id: string }, b: { id: string }, c: { id: string }
    let partyAB: { id: string }
    let item1: { id: string }, item2: { id: string }

    beforeEach(async () => {
        await resetDatabase(prisma)
        await createCity({ id: cityId })
        bodyId = (await createAdministrativeBody(cityId)).id
        await createMeeting(cityId, { id: meetingId, administrativeBodyId: bodyId, dateTime: new Date('2026-10-01T16:00:00Z') })
        userId = (await createUser('office@example.org')).id
        a = await createPerson(cityId, { name: 'Άννα Αλεξίου' })
        b = await createPerson(cityId, { name: 'Βασίλης Βλάχος' })
        c = await createPerson(cityId, { name: 'Γιώργος Γεωργίου' })
        partyAB = await prisma.party.create({ data: { cityId, name: 'Παράταξη Α', name_en: 'Party A', name_short: 'Α', name_short_en: 'A', colorHex: '#123456' } })
        const partyC = await prisma.party.create({ data: { cityId, name: 'Παράταξη Γ', name_en: 'Party C', name_short: 'Γ', name_short_en: 'C', colorHex: '#654321' } })
        for (const [person, party] of [[a, partyAB], [b, partyAB], [c, partyC]] as const) {
            await prisma.role.create({ data: { personId: person.id, partyId: party.id } })
            await prisma.role.create({ data: { personId: person.id, administrativeBodyId: bodyId } })
        }
        item1 = await createSubject(meetingId, cityId, { name: 'Θέμα 1', agendaItemIndex: 1 })
        item2 = await createSubject(meetingId, cityId, { name: 'Θέμα 2', agendaItemIndex: 2 })
        await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [] })
    })

    const allPresent = () => [a, b, c].map(p => ({ personId: p.id, status: 'PRESENT' as const }))

    const votesOf = async (subjectId: string) => (await prisma.subjectVote.findMany({ where: { subjectId }, select: { personId: true, voteType: true, source: true } }))
        .map(v => [v.personId, v.voteType, v.source]).sort()

    test('a party pick names only the members of the party present at the item, by the departure the office entered (G5)', async () => {
        // Βλάχος left before item 2.
        await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE', subjectId: item2.id }] })
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item2.id, title: null, withdrawn: false, decisionNumber: '12/2026', summary: null, result: 'majority',
            picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }],
        })
        expect(await votesOf(item2.id)).toEqual([
            [a.id, 'AGAINST', 'manual'],
            [c.id, 'FOR', 'decision'],
        ].sort())
    })

    test('a member named on their own overrides the party pick (G6)', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
            picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }, { kind: 'person', personId: b.id, vote: 'ABSTAIN' }],
        })
        expect(await votesOf(item1.id)).toEqual([
            [a.id, 'AGAINST', 'manual'],
            [b.id, 'ABSTAIN', 'manual'],
            [c.id, 'FOR', 'decision'],
        ].sort())
    })

    test('a document that arrives later with other votes and another number leaves the entry, and the admins see the difference (G11)', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: 'Εγκρίνει τον προϋπολογισμό.', result: 'unanimous', picks: [],
        })
        const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
        await handlePollDecisionsResult(task.id, makePollDecisionsResult({
            matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' })],
            extractions: {
                decisions: [makeExtractedDecision({
                    subjectId: item1.id, rollCallPresent: [a.id, b.id, c.id], decisionNumber: '12/2026', summary: 'Άλλη περίληψη.',
                    voteResult: 'Κατά πλειοψηφία', voteDetails: [{ personId: c.id, name: 'Γεωργίου Γιώργος', vote: 'AGAINST' }],
                })],
                warnings: [],
            },
        }))

        const decision = await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })
        expect(decision).toMatchObject({
            pdfUrl: 'https://example.com/1.pdf', ada: 'ΑΔΑ-1',
            decisionNumber: '11/2026', summary: 'Εγκρίνει τον προϋπολογισμό.', voteResultPhrase: 'Ομόφωνα', enteredById: userId,
        })
        // The rows stay the entry's: everyone present FOR.
        expect((await votesOf(item1.id)).map(([personId, vote]) => [personId, vote])).toEqual([[a.id, 'FOR'], [b.id, 'FOR'], [c.id, 'FOR']].sort())
        const differences = (await explainMeeting(cityId, meetingId)).issues.filter(i => i.code === 'ENTRY_DISAGREES')
        expect(differences.map(i => [i.params.kind, i.personId ?? null])).toEqual([
            ['decisionNumber', null], ['result', null], ['vote', c.id],
        ])
    })

    describe('what the office entered survives a re-run (G14)', () => {
        let officeItem: string

        beforeEach(async () => {
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item1.id, title: 'Έγκριση προϋπολογισμού 2027', withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
                picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
            })
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item2.id, title: null, withdrawn: true, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
            })
            officeItem = (await addOutOfAgendaItem(cityId, meetingId, userId, 'Κατεπείγουσα προμήθεια αλατιού')).id
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: officeItem, title: null, withdrawn: false, decisionNumber: '10/2026', summary: null, result: 'unanimous',
                picks: [{ kind: 'person', personId: b.id, vote: 'PRESENT' }],
            })
        })

        async function expectEntryKept() {
            const subjects = await prisma.subject.findMany({ where: { cityId, councilMeetingId: meetingId }, include: { decision: true } })
            const byId = new Map(subjects.map(s => [s.id, s]))
            expect(byId.get(item1.id)?.agendaItemTitle).toBe('Έγκριση προϋπολογισμού 2027')
            expect(byId.get(item1.id)?.decision?.decisionNumber).toBe('11/2026')
            expect(byId.get(item2.id)?.withdrawn).toBe(true)
            expect(byId.get(officeItem)).toMatchObject({ agendaItemTitle: 'Κατεπείγουσα προμήθεια αλατιού', nonAgendaReason: 'outOfAgenda', createdById: userId })
            expect(byId.get(officeItem)?.decision?.decisionNumber).toBe('10/2026')
            expect(subjects.filter(s => s.nonAgendaReason === 'outOfAgenda').map(s => s.id)).toEqual([officeItem])
            expect(await votesOf(item1.id)).toContainEqual([c.id, 'AGAINST', 'manual'])
            expect(await votesOf(officeItem)).toContainEqual([b.id, 'PRESENT', 'manual'])
        }

        test('a forced processAgenda', async () => {
            await saveSubjectsForMeeting([
                makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, agendaItemTitle: 'Θέμα 1 όπως στην πρόσκληση' }),
                makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, agendaItemTitle: 'Θέμα 2 όπως στην πρόσκληση', withdrawn: false }),
            ], cityId, meetingId, undefined, { pruneUnmatched: true })
            await expectEntryKept()
        })

        test('a forced summarize: the office item is updated in place, and no other out-of-agenda subject is created', async () => {
            const sent = await getSummarizeRequestBody(meetingId, cityId, [], undefined, { force: true })
            expect(sent.outOfAgendaComplete).toBe(true)
            expect(sent.existingSubjects.map(s => s.id)).toContain(officeItem)

            await saveSubjectsForMeeting([
                makeSubject({ id: item1.id, name: 'Προϋπολογισμός', agendaItemIndex: 1 }),
                makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2 }),
                makeSubject({ id: officeItem, name: 'Αλάτι για τον χιονιά', agendaItemIndex: 'OUT_OF_AGENDA', description: 'Η συζήτηση.' }),
                makeSubject({ name: 'Ένα έκτακτο θέμα που βρήκε η περίληψη', agendaItemIndex: 'OUT_OF_AGENDA' }),
                makeSubject({ name: 'Ανακοινώσεις', agendaItemIndex: 'BEFORE_AGENDA' }),
            ], cityId, meetingId)

            await expectEntryKept()
            const office = await prisma.subject.findUniqueOrThrow({ where: { id: officeItem } })
            expect(office.description).toBe('Η συζήτηση.')
            expect(await prisma.subject.count({ where: { cityId, councilMeetingId: meetingId, nonAgendaReason: 'beforeAgenda' } })).toBe(1)
        })
    })

    describe('the list of out-of-agenda items', () => {
        test('the office adds and removes its items, or marks that there are none, only before a summarize', async () => {
            const item = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο')
            await expect(setNoOutOfAgendaItems(cityId, meetingId, true)).rejects.toMatchObject({ code: 'outOfAgendaItemsExist' })
            await removeOutOfAgendaItem(cityId, meetingId, item.id)
            await setNoOutOfAgendaItems(cityId, meetingId, true)
            expect((await getSummarizeRequestBody(meetingId, cityId, [])).outOfAgendaComplete).toBe(true)

            await createTaskStatus(meetingId, cityId, { type: 'summarize', status: 'succeeded' })
            await expect(addOutOfAgendaItem(cityId, meetingId, userId, 'Αργότερα')).rejects.toMatchObject({ code: 'summarizeRan' })
        })

        test('an item that summarize found cannot be removed by the office, but it can be renamed', async () => {
            const found = await createSubject(meetingId, cityId, { name: 'Έκτακτο που βρήκε η περίληψη', nonAgendaReason: 'outOfAgenda' })
            await expect(removeOutOfAgendaItem(cityId, meetingId, found.id)).rejects.toMatchObject({ code: 'notAnOfficeItem' })
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: found.id, title: 'Ο τίτλος του γραφείου', withdrawn: false, decisionNumber: '9/2026', summary: null, result: 'unanimous', picks: [],
            })
            expect(await prisma.subject.findUniqueOrThrow({ where: { id: found.id } })).toMatchObject({ agendaItemTitle: 'Ο τίτλος του γραφείου', editedById: userId })
        })
    })

    test('a refused save leaves the item as it was', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
            picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
        })
        await expect(saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '99/2026', summary: null, result: 'unanimous',
            picks: [{ kind: 'person', personId: 'not-a-person', vote: 'AGAINST' }],
        })).rejects.toMatchObject({ code: 'personNotInCity' })
        expect((await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })).decisionNumber).toBe('11/2026')
        expect(await votesOf(item1.id)).toContainEqual([c.id, 'AGAINST', 'manual'])
    })

    test('an item the body took no decision on has no votes and waits for no document (G16)', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '99/2026', summary: 'Ενημέρωση για τα έργα.', result: 'none',
            picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
        })
        expect(await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).toMatchObject({ noDecision: true, withdrawn: false, editedById: userId })
        expect(await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })).toMatchObject({
            decisionNumber: null, summary: 'Ενημέρωση για τα έργα.', voteResultPhrase: null, pdfUrl: null, enteredById: userId,
        })
        expect(await votesOf(item1.id)).toEqual([])
        expect((await explainMeeting(cityId, meetingId)).issues.filter(i => i.subjectId === item1.id)).toEqual([])
        // Only the other item still waits for a document.
        const waiting = await prisma.subject.findMany({ where: { cityId, councilMeetingId: meetingId, ...DECISION_ELIGIBLE_SUBJECT_WHERE, ...AWAITING_DOCUMENT_SUBJECT_WHERE }, select: { id: true } })
        expect(waiting.map(s => s.id)).toEqual([item2.id])

        // The office changes its mind: the item has a decision after all.
        await saveItemEntry(cityId, meetingId, userId, { subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'unanimous', picks: [] })
        expect((await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).noDecision).toBe(false)
        expect((await votesOf(item1.id)).map(([, vote]) => vote)).toEqual(['FOR', 'FOR', 'FOR'])
    })

    test('more κατά than υπέρ in the entry is a rejected item (G19)', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
            picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }],
        })
        const votes = (await votesOf(item1.id)).map(([, voteType]) => ({ voteType: voteType as VoteType }))
        expect(resultKey({ withdrawn: false, hasDecision: true, votes })).toBe('rejected')
    })

    test('«Αναίρεση καταχώρισης» takes the entry of an item back', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: 'Ο τίτλος του γραφείου', withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
            picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
        })
        await saveItemEntry(cityId, meetingId, userId, { subjectId: item2.id, title: null, withdrawn: false, decisionNumber: null, summary: null, result: 'none', picks: [] })
        await clearItemEntry(cityId, meetingId, userId, item1.id)
        await clearItemEntry(cityId, meetingId, userId, item2.id)
        expect(await prisma.decision.count({ where: { subjectId: { in: [item1.id, item2.id] } } })).toBe(0)
        expect(await votesOf(item1.id)).toEqual([])
        expect(await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).toMatchObject({ agendaItemTitle: 'Ο τίτλος του γραφείου', withdrawn: false, noDecision: false })
        expect((await prisma.subject.findUniqueOrThrow({ where: { id: item2.id } })).noDecision).toBe(false)
    })

    test('the office cannot change an item or an attendance that came from a document only (G18)', async () => {
        await prisma.meetingAttendance.deleteMany({ where: { cityId, councilMeetingId: meetingId } })
        const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
        await handlePollDecisionsResult(task.id, makePollDecisionsResult({
            matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' })],
            extractions: {
                decisions: [makeExtractedDecision({ subjectId: item1.id, rollCallPresent: [a.id, b.id, c.id], decisionNumber: '12/2026', voteResult: 'Ομόφωνα' })],
                warnings: [],
            },
        }))
        await expect(saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '99/2026', summary: null, result: 'majority',
            picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
        })).rejects.toMatchObject({ code: 'fromDocument' })
        expect(await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })).toMatchObject({ decisionNumber: '12/2026', enteredById: null })
        await expect(saveAttendance(cityId, meetingId, userId, { rollCall: [{ personId: a.id, status: 'ABSENT' }], changes: [] })).rejects.toMatchObject({ code: 'fromDocument' })
        // An item with no document stays open to the office.
        await saveItemEntry(cityId, meetingId, userId, { subjectId: item2.id, title: null, withdrawn: false, decisionNumber: '13/2026', summary: null, result: 'unanimous', picks: [] })
        expect((await prisma.decision.findUniqueOrThrow({ where: { subjectId: item2.id } })).enteredById).toBe(userId)
    })

    test('the attendance is saved whole: a second save replaces the first, and a refused one changes nothing', async () => {
        await saveAttendance(cityId, meetingId, userId, {
            rollCall: [{ personId: a.id, status: 'ABSENT' }, { personId: b.id, status: 'PRESENT' }, { personId: c.id, status: 'PRESENT' }],
            changes: [{ personId: a.id, kind: 'ARRIVAL', subjectId: item2.id }, { personId: b.id, kind: 'DEPARTURE', subjectId: item2.id }],
        })
        const events = () => prisma.attendanceEvent.findMany({ where: { cityId, councilMeetingId: meetingId, source: 'manual' }, select: { personId: true, kind: true }, orderBy: { createdAt: 'asc' } })
        expect(await events()).toEqual([{ personId: a.id, kind: 'ARRIVAL' }, { personId: b.id, kind: 'DEPARTURE' }])

        await expect(saveAttendance(cityId, meetingId, userId, {
            rollCall: allPresent(), changes: [{ personId: c.id, kind: 'DEPARTURE', subjectId: 'not-a-subject' }],
        })).rejects.toMatchObject({ code: 'subjectNotInMeeting' })
        expect(await events()).toHaveLength(2)
        expect(await prisma.meetingAttendance.count({ where: { cityId, councilMeetingId: meetingId, source: 'manual', status: 'ABSENT' } })).toBe(1)

        await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: c.id, kind: 'DEPARTURE', subjectId: item1.id }] })
        expect(await events()).toEqual([{ personId: c.id, kind: 'DEPARTURE' }])
        expect(await prisma.meetingAttendance.count({ where: { cityId, councilMeetingId: meetingId, source: 'manual', status: 'ABSENT' } })).toBe(0)
    })

    test('an entered item keeps its place when a later summarize reads it as withdrawn', async () => {
        await saveItemEntry(cityId, meetingId, userId, { subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'unanimous', picks: [] })
        expect((await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).editedById).toBeNull()
        await saveSubjectsForMeeting([makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, withdrawn: true }), makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, withdrawn: true })], cityId, meetingId)
        expect((await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).withdrawn).toBe(false)
        // An item the office did not touch follows the task.
        expect((await prisma.subject.findUniqueOrThrow({ where: { id: item2.id } })).withdrawn).toBe(true)
    })

    test('«Αναίρεση καταχώρισης» refuses an item that holds nothing of the office', async () => {
        await prisma.subject.update({ where: { id: item1.id }, data: { withdrawn: true } })
        await expect(clearItemEntry(cityId, meetingId, userId, item1.id)).rejects.toMatchObject({ code: 'fromDocument' })
        expect(await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).toMatchObject({ withdrawn: true, editedById: null })
    })

    test('a document picked from the candidates fills the entered decision, and its unlink keeps the entry and frees the document', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'unanimous', picks: [],
        })
        const candidate = await prisma.decisionCandidate.create({ data: {
            cityId, councilMeetingId: meetingId, ada: 'ΑΔΑ-7', title: 'Απόφαση', pdfUrl: 'https://example.com/7.pdf', decisionNumber: '12/2026', readStatus: 'ok',
        } })
        await assignCandidate(cityId, meetingId, candidate.id, item1.id, userId)
        expect(await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })).toMatchObject({
            ada: 'ΑΔΑ-7', pdfUrl: 'https://example.com/7.pdf', decisionNumber: '11/2026', enteredById: userId,
        })

        await deleteDecision(item1.id)
        expect(await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })).toMatchObject({ ada: null, pdfUrl: null, decisionNumber: '11/2026' })
        expect((await prisma.decisionCandidate.findUniqueOrThrow({ where: { id: candidate.id } })).decisionId).toBeNull()
    })
})
