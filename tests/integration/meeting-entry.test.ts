/** @jest-environment node */
jest.mock('@/lib/tasks/generateHighlight', () => ({ handleGenerateHighlightResult: jest.fn() }))
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn(), isUserAuthorizedToEdit: jest.fn().mockResolvedValue(true) }))
jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: jest.fn() }))
jest.mock('next/cache', () => ({ ...jest.requireActual('next/cache'), revalidateTag: jest.fn(), revalidatePath: jest.fn() }))
jest.mock('@/lib/tasks/fixTranscriptInternal', () => ({ ...jest.requireActual('@/lib/tasks/fixTranscriptInternal'), requestFixTranscriptInternal: jest.fn() }))
// The real write, which a test can make fail or place in the order of the calls.
jest.mock('@/lib/db/derivationFacts', () => {
    const actual = jest.requireActual('@/lib/db/derivationFacts')
    return { ...actual, replaceDerivedRows: jest.fn(actual.replaceDerivedRows) }
})

import { revalidateTag } from 'next/cache'
import { after } from 'next/server'

import { DiscussionStatus } from '@/lib/apiTypes'
import prisma from '@/lib/db/prisma'
import { replaceDerivedRows } from '@/lib/db/derivationFacts'
import { AWAITING_DOCUMENT_SUBJECT_WHERE, DECISION_ELIGIBLE_SUBJECT_WHERE } from '@/lib/db/decisionEligibility'
import { handlePollDecisionsResult } from '@/lib/tasks/pollDecisions'
import { handleProcessAgendaResult } from '@/lib/tasks/processAgenda'
import { handleSummarizeResult } from '@/lib/tasks/summarize'
import { handleTaskUpdate } from '@/lib/tasks/tasks'
import { handleTranscribeResult } from '@/lib/tasks/transcribe'
import { explainMeeting, loadDerivationInput } from '@/lib/derivation'
import { rederiveMeetingQuietly } from '@/lib/derivation/rederive'
import { getSummarizeRequestBody, saveSubjectsForMeeting } from '@/lib/db/utils'
import {
    addOutOfAgendaItem, clearItemEntry, getMeetingEntry, removeOutOfAgendaItem, saveAttendance, saveItemEntry, saveItemTitle,
    setDecisionsTableProtocolNumber, setNoOutOfAgendaItems,
} from '@/lib/db/meetingEntry'
import { getDecisionsTableData } from '@/lib/decisionsTable/getDecisionsTableData'
import { wordCellLines } from '@/components/meetings/docx/DecisionsTableDocx'
import { orderRecordSubjects } from '@/lib/utils/subjects'
import type { SavedItem } from '@/lib/zod-schemas/meetingEntry'
import { applyCandidateConflictResolution, assignCandidate } from '@/lib/db/decisionCandidates'
import { deleteDecision } from '@/lib/db/decisions'
import { getHeldDecision, saveDecision, unlinkDecision } from '@/lib/db/decisionLinks'
import { getSubjectsForMeeting } from '@/lib/db/subject'
import { recordForViewer } from '@/lib/votesForViewer'
import { buildRollCall } from '@/lib/minutes/builders'
import { getMinutesData } from '@/lib/minutes/getMinutesData'
import { resetDatabase } from '../helpers/test-db'
import { createAdministrativeBody, createCity, createMeeting, createPerson, createSpeakerSegment, createSpeakerTag, createSubject, createTaskStatus, createUser, createUtterance } from '../helpers/factories'
import { makeExtractedDecision, makePollDecisionsMatch, makePollDecisionsResult, makeProcessAgendaResult, makeSubject, makeSummarizeResult } from '../helpers/builders'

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

    /** The results of the two tasks, by the handlers that receive them. */
    const rerunProcessAgenda = async (subjects: ReturnType<typeof makeSubject>[]) =>
        handleProcessAgendaResult((await createTaskStatus(meetingId, cityId, { type: 'processAgenda' })).id, makeProcessAgendaResult(subjects))
    const rerunSummarize = async (subjects: ReturnType<typeof makeSubject>[]) =>
        handleSummarizeResult((await createTaskStatus(meetingId, cityId, { type: 'summarize' })).id, makeSummarizeResult({ subjects }))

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

    describe('a party pick follows the attendance and the order of the items', () => {
        const partyAgainst = () => ({ kind: 'party' as const, partyId: partyAB.id, vote: 'AGAINST' as const })
        const save = (subjectId: string, over: Partial<SavedItem> = {}) => saveItemEntry(cityId, meetingId, userId, {
            subjectId, title: null, withdrawn: false, decisionNumber: null, summary: null, result: 'majority', picks: [partyAgainst()], ...over,
        })
        const voteOf = async (subjectId: string) => Object.fromEntries((await votesOf(subjectId)).map(([personId, vote]) => [personId, vote]))
        const rowOf = async (subjectId: string) => (await getDecisionsTableData(cityId, meetingId)).table.rows.find(row => row.subject.id === subjectId)
        const removeAttendance = () => prisma.meetingAttendance.deleteMany({ where: { cityId, councilMeetingId: meetingId } })
        const storedPicks = async (subjectId: string) => (await getMeetingEntry(cityId, meetingId)).picks[subjectId]

        async function addMember(name: string, partyId: string) {
            const person = await createPerson(cityId, { name })
            await prisma.role.create({ data: { personId: person.id, partyId } })
            await prisma.role.create({ data: { personId: person.id, administrativeBodyId: bodyId } })
            return person
        }

        test('a roll call entered after the item leaves only the present members of the party with the vote', async () => {
            const { partyId: partyC } = await prisma.role.findFirstOrThrow({ where: { personId: c.id, partyId: { not: null } } })
            const d = await addMember('Δήμητρα Δήμου', partyAB.id), e = await addMember('Ελένη Ευθυμίου', partyAB.id)
            const f = await addMember('Ζωή Ζώη', partyC!)
            await removeAttendance()
            await save(item1.id)
            await saveAttendance(cityId, meetingId, userId, {
                rollCall: [a, b, c, d, e, f].map(p => ({ personId: p.id, status: [b, d, e].includes(p) ? 'ABSENT' as const : 'PRESENT' as const })), changes: [],
            })
            expect(await voteOf(item1.id)).toEqual({ [a.id]: 'AGAINST', [c.id]: 'FOR', [f.id]: 'FOR' })
            expect(await rowOf(item1.id)).toMatchObject({ result: 'majority', voteCounts: { forCount: 2, againstCount: 1 } })
        })

        test.each(['party', 'person'] as const)('a member named by a %s pick who left before the item, by a later correction, has no vote', async kind => {
            await save(item2.id, { picks: [kind === 'party' ? partyAgainst() : { kind, personId: b.id, vote: 'AGAINST' }] })
            expect(await voteOf(item2.id)).toMatchObject({ [b.id]: 'AGAINST' })
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE', subjectId: item2.id }] })
            expect(await voteOf(item2.id)).toEqual({ [a.id]: kind === 'party' ? 'AGAINST' : 'FOR', [c.id]: 'FOR' })
        })

        test('one save of a number that moves the item names the members present at its new place', async () => {
            await prisma.administrativeBody.update({ where: { id: bodyId }, data: { decisionConventions: {
                version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
                statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only',
                mayorStatedSeparately: true, decisionNumbersFollowDiscussion: true, provenance: { source: 'manual' },
            } } })
            await save(item1.id, { decisionNumber: '10/2026', result: 'unanimous', picks: [] })
            await save(item2.id, { decisionNumber: '11/2026', result: 'unanimous', picks: [] })
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE', subjectId: item1.id }] })
            expect(await voteOf(item2.id)).toEqual({ [a.id]: 'FOR', [c.id]: 'FOR' })
            // Number 9 puts item 2 before item 1, where Βλάχος was still present.
            await save(item2.id, { decisionNumber: '9/2026' })
            expect(await voteOf(item2.id)).toEqual({ [a.id]: 'AGAINST', [b.id]: 'AGAINST', [c.id]: 'FOR' })
        })

        test('a member named alone keeps that vote over the party after the attendance changes (G6)', async () => {
            await save(item1.id, { picks: [{ kind: 'person', personId: b.id, vote: 'ABSTAIN' }, partyAgainst()] })
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: c.id, kind: 'DEPARTURE', subjectId: item1.id }] })
            expect(await votesOf(item1.id)).toEqual([[a.id, 'AGAINST', 'manual'], [b.id, 'ABSTAIN', 'manual']].sort())
        })

        test('before a roll call exists the pick names the members of the party on the body', async () => {
            const outsider = await createPerson(cityId, { name: 'Ηλίας Ηλιάδης' })
            await prisma.role.create({ data: { personId: outsider.id, partyId: partyAB.id } })
            await removeAttendance()
            await save(item1.id)
            expect(await votesOf(item1.id)).toEqual([[a.id, 'AGAINST', 'manual'], [b.id, 'AGAINST', 'manual']].sort())
            await save(item1.id, { picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }] })
            expect(await votesOf(item1.id)).toEqual([[c.id, 'AGAINST', 'manual']])
        })

        test('an unread document of another item, which stops the derivation, does not stop the picks from following the roll call', async () => {
            await prisma.decision.create({ data: { subjectId: item2.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' } })
            await prisma.subjectVote.create({ data: { subjectId: item2.id, personId: c.id, voteType: 'FOR', source: 'decision' } })
            await save(item1.id)
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE', subjectId: item1.id }] })
            expect((await explainMeeting(cityId, meetingId)).issues.map(i => i.code)).toEqual(['NO_STORED_FACTS'])
            expect(await votesOf(item1.id)).toEqual([[a.id, 'AGAINST', 'manual']])
            expect(await votesOf(item2.id)).toEqual([[c.id, 'FOR', 'decision']])
        })

        test('the entry gives the saved pick back as one party, also when no member of it is present', async () => {
            await save(item1.id)
            await saveAttendance(cityId, meetingId, userId, { rollCall: [a, b, c].map(p => ({ personId: p.id, status: p === c ? 'PRESENT' as const : 'ABSENT' as const })), changes: [] })
            expect(await storedPicks(item1.id)).toEqual([partyAgainst()])
        })

        test('an undo, a withdrawn mark and «no decision» remove the picks, also with a document linked', async () => {
            const picksColumn = async () => (await prisma.decision.findUnique({ where: { subjectId: item1.id }, select: { entryPicks: true } }))?.entryPicks ?? null
            await save(item1.id)
            await save(item1.id, { result: 'none' })
            expect(await picksColumn()).toBeNull()

            await saveDecision(cityId, meetingId, { subjectId: item1.id, pdfUrl: 'https://example.com/1.pdf', ada: 'ΑΔΑ-1', createdById: userId })
            for (const remove of [() => save(item1.id, { withdrawn: true, picks: [] }), () => clearItemEntry(cityId, meetingId, userId, item1.id)]) {
                await prisma.decision.update({ where: { subjectId: item1.id }, data: { enteredByOffice: true } })
                await save(item1.id)
                expect(await picksColumn()).toEqual([partyAgainst()])
                await remove()
                expect(await picksColumn()).toBeNull()
                expect(await votesOf(item1.id)).toEqual([])
            }
        })

        test('a party of another city is refused', async () => {
            await expect(save(item1.id, { picks: [{ kind: 'party', partyId: 'not-a-party', vote: 'AGAINST' }] })).rejects.toMatchObject({ code: 'invalid' })
            expect(await prisma.decision.count({ where: { subjectId: item1.id } })).toBe(0)
        })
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
        let item3: { id: string }
        let before: Awaited<ReturnType<typeof stored>>

        beforeEach(async () => {
            item3 = await createSubject(meetingId, cityId, { name: 'Θέμα 3', agendaItemIndex: 3 })
            await saveAttendance(cityId, meetingId, userId, {
                rollCall: allPresent().map(row => (row.personId === a.id ? { ...row, status: 'ABSENT' as const } : row)),
                changes: [{ personId: a.id, kind: 'ARRIVAL', subjectId: item3.id }, { personId: c.id, kind: 'DEPARTURE', subjectId: item3.id }],
            })
            await setDecisionsTableProtocolNumber(cityId, meetingId, '4567/2026')
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item1.id, title: 'Έγκριση προϋπολογισμού 2027', withdrawn: false, decisionNumber: '11/2026', summary: 'Εγκρίνει τον προϋπολογισμό.', result: 'majority',
                picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
            })
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item2.id, title: null, withdrawn: true, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
            })
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item3.id, title: null, withdrawn: false, decisionNumber: null, summary: 'Ενημέρωση για τα έργα.', result: 'none', picks: [],
            })
            officeItem = (await addOutOfAgendaItem(cityId, meetingId, userId, 'Κατεπείγουσα προμήθεια αλατιού')).id
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: officeItem, title: null, withdrawn: false, decisionNumber: '10/2026', summary: null, result: 'unanimous',
                picks: [{ kind: 'person', personId: b.id, vote: 'PRESENT' }],
            })
            before = await stored()
        })

        /** All that the office entered, as the database holds it. The titles that follow the agenda are not in it. */
        async function stored() {
            const { protocolNumber, noOutOfAgendaItems, rollCall, changes, picks } = await getMeetingEntry(cityId, meetingId)
            const ids = [item1.id, item2.id, item3.id, officeItem]
            const items = await prisma.subject.findMany({
                where: { id: { in: ids } }, orderBy: { id: 'asc' },
                select: {
                    id: true, nonAgendaReason: true, withdrawn: true, noDecision: true,
                    addedByOffice: true, titleSetByOffice: true, withdrawnOrNoDecisionSetByOffice: true, createdById: true, editedById: true, decision: true,
                },
            })
            return {
                protocolNumber, noOutOfAgendaItems, changes, picks, items,
                rollCall: Object.fromEntries(rollCall.map(row => [row.personId, row.status])),
                votes: await Promise.all(ids.map(votesOf)),
            }
        }

        async function expectEntryKept() {
            const subjects = await prisma.subject.findMany({ where: { cityId, councilMeetingId: meetingId }, include: { decision: true } })
            const byId = new Map(subjects.map(s => [s.id, s]))
            expect(byId.get(item1.id)?.agendaItemTitle).toBe('Έγκριση προϋπολογισμού 2027')
            expect(byId.get(item1.id)?.decision).toMatchObject({ decisionNumber: '11/2026', summary: 'Εγκρίνει τον προϋπολογισμό.', voteResultPhrase: 'Κατά πλειοψηφία' })
            expect(byId.get(item2.id)?.withdrawn).toBe(true)
            expect(byId.get(item3.id)).toMatchObject({ noDecision: true, withdrawn: false, decision: { decisionNumber: null, summary: 'Ενημέρωση για τα έργα.' } })
            expect(byId.get(officeItem)).toMatchObject({ agendaItemTitle: 'Κατεπείγουσα προμήθεια αλατιού', nonAgendaReason: 'outOfAgenda', createdById: userId })
            expect(byId.get(officeItem)?.decision?.decisionNumber).toBe('10/2026')
            expect(subjects.filter(s => s.nonAgendaReason === 'outOfAgenda').map(s => s.id)).toEqual([officeItem])
            expect(await votesOf(item1.id)).toContainEqual([c.id, 'AGAINST', 'manual'])
            expect(await votesOf(officeItem)).toContainEqual([b.id, 'PRESENT', 'manual'])

            const after = await stored()
            expect(after.protocolNumber).toBe('4567/2026')
            expect(after.rollCall).toEqual({ [a.id]: 'ABSENT', [b.id]: 'PRESENT', [c.id]: 'PRESENT' })
            expect(after.changes.map(({ personId, kind, subjectId }) => [personId, kind, subjectId]))
                .toEqual([[a.id, 'ARRIVAL', item3.id], [c.id, 'DEPARTURE', item3.id]])
            expect(after).toEqual(before)
        }

        test('a forced processAgenda', async () => {
            await rerunProcessAgenda([
                makeSubject({ name: 'Θέμα 1', agendaItemIndex: 1, agendaItemTitle: 'Θέμα 1 όπως στην πρόσκληση' }),
                makeSubject({ name: 'Θέμα 2', agendaItemIndex: 2, agendaItemTitle: 'Θέμα 2 όπως στην πρόσκληση', withdrawn: false }),
                makeSubject({ name: 'Θέμα 3', agendaItemIndex: 3, agendaItemTitle: 'Θέμα 3 όπως στην πρόσκληση' }),
            ])
            await expectEntryKept()
        })

        test('a processAgenda that lists none of the entered items', async () => {
            await rerunProcessAgenda([makeSubject({ name: 'Θέμα από άλλη πρόσκληση', agendaItemIndex: 9 })])
            await expectEntryKept()
        })

        test('a forced summarize: the office item is updated in place, and no other out-of-agenda subject is created', async () => {
            const sent = await getSummarizeRequestBody(meetingId, cityId, [], undefined, { force: true })
            expect(sent.outOfAgendaComplete).toBe(true)
            expect(sent.existingSubjects.map(s => s.id)).toContain(officeItem)

            await rerunSummarize([
                makeSubject({ id: item1.id, name: 'Προϋπολογισμός', agendaItemIndex: 1 }),
                makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2 }),
                makeSubject({ id: item3.id, name: 'Θέμα 3', agendaItemIndex: 3 }),
                makeSubject({ id: officeItem, name: 'Αλάτι για τον χιονιά', agendaItemIndex: 'OUT_OF_AGENDA', description: 'Η συζήτηση.' }),
                makeSubject({ name: 'Ένα έκτακτο θέμα που βρήκε η περίληψη', agendaItemIndex: 'OUT_OF_AGENDA' }),
                makeSubject({ name: 'Ανακοινώσεις', agendaItemIndex: 'BEFORE_AGENDA' }),
            ])

            await expectEntryKept()
            const office = await prisma.subject.findUniqueOrThrow({ where: { id: officeItem } })
            expect(office.description).toBe('Η συζήτηση.')
            expect(await prisma.subject.count({ where: { cityId, councilMeetingId: meetingId, nonAgendaReason: 'beforeAgenda' } })).toBe(1)
        })
    })

    test.each([
        ['processAgenda', rerunProcessAgenda],
        ['summarize', rerunSummarize],
    ])('«no out-of-agenda items» survives a re-run of %s, which adds none (G14)', async (_, rerun) => {
        await setNoOutOfAgendaItems(cityId, meetingId, true)
        await rerun([
            makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1 }),
            makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2 }),
            makeSubject({ name: 'Έκτακτο που βρήκε η εργασία', agendaItemIndex: 'OUT_OF_AGENDA' }),
        ])
        expect((await getMeetingEntry(cityId, meetingId)).noOutOfAgendaItems).toBe(true)
        expect(await prisma.subject.count({ where: { cityId, councilMeetingId: meetingId, nonAgendaReason: 'outOfAgenda' } })).toBe(0)
        expect((await getSummarizeRequestBody(meetingId, cityId, [], undefined, { force: true })).outOfAgendaComplete).toBe(true)
    })

    describe('the entry of a clerk whose account is deleted', () => {
        const entry = (subjectId: string, over: Partial<SavedItem> = {}): SavedItem =>
            ({ subjectId, title: null, withdrawn: false, decisionNumber: '11/2026', summary: 'Κείμενο', result: 'unanimous', picks: [], ...over })
        const deleteClerk = () => prisma.user.delete({ where: { id: userId } })
        const decisionOf = (subjectId: string) => prisma.decision.findUniqueOrThrow({ where: { subjectId } })

        test('the meeting still derives, and a later entry gets its FOR votes', async () => {
            await saveItemEntry(cityId, meetingId, userId, entry(item1.id))
            await deleteClerk()

            expect((await explainMeeting(cityId, meetingId)).issues.map(i => i.code)).not.toContain('NO_STORED_FACTS')
            const allFor = [a, b, c].map(p => [p.id, 'FOR', 'decision']).sort()
            expect(await votesOf(item1.id)).toEqual(allFor)

            const next = await createUser('next@example.org')
            await saveItemEntry(cityId, meetingId, next.id, entry(item2.id, { decisionNumber: '12/2026' }))
            expect(await votesOf(item1.id)).toEqual(allFor)
            expect(await votesOf(item2.id)).toEqual(allFor)
            await saveItemEntry(cityId, meetingId, next.id, entry(item1.id, { decisionNumber: '13/2026' }))
            expect((await decisionOf(item1.id)).decisionNumber).toBe('13/2026')
        })

        test('a poll with another number keeps the entered number, summary and result', async () => {
            await saveItemEntry(cityId, meetingId, userId, entry(item1.id))
            await deleteClerk()
            const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
            await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' })],
                extractions: {
                    decisions: [makeExtractedDecision({
                        subjectId: item1.id, rollCallPresent: [a.id, b.id, c.id], decisionNumber: '99/2026', summary: 'Άλλη περίληψη.', voteResult: 'Κατά πλειοψηφία',
                    })],
                    warnings: [],
                },
            }))
            expect(await decisionOf(item1.id)).toMatchObject({ ada: 'ΑΔΑ-1', decisionNumber: '11/2026', summary: 'Κείμενο', voteResultPhrase: 'Ομόφωνα' })
            expect((await explainMeeting(cityId, meetingId)).issues.filter(i => i.code === 'ENTRY_DISAGREES').map(i => i.params.kind)).toEqual(['decisionNumber', 'result'])

            await deleteDecision(item1.id)
            expect(await decisionOf(item1.id)).toMatchObject({ ada: null, pdfUrl: null, decisionNumber: '11/2026', summary: 'Κείμενο' })
        })

        test('a second save of the subjects keeps the item, the title and the marks of the office', async () => {
            const officeItem = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο του γραφείου')
            await saveItemEntry(cityId, meetingId, userId, entry(item1.id, { title: 'Ο τίτλος του γραφείου' }))
            await saveItemEntry(cityId, meetingId, userId, entry(item2.id, { withdrawn: true, decisionNumber: null, summary: null }))
            await deleteClerk()

            expect((await getSummarizeRequestBody(meetingId, cityId, [], undefined, { force: true })).outOfAgendaComplete).toBe(true)
            await rerunProcessAgenda([
                makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, agendaItemTitle: 'Θέμα 1 όπως στην πρόσκληση' }),
                makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, withdrawn: false }),
                makeSubject({ name: 'Έκτακτο της περίληψης', agendaItemIndex: 'OUT_OF_AGENDA' }),
            ])

            const subjects = await prisma.subject.findMany({ where: { cityId, councilMeetingId: meetingId } })
            expect(subjects.map(s => s.id).sort()).toEqual([item1.id, item2.id, officeItem.id].sort())
            expect(subjects.find(s => s.id === item1.id)?.agendaItemTitle).toBe('Ο τίτλος του γραφείου')
            expect(subjects.find(s => s.id === item2.id)?.withdrawn).toBe(true)

            await expect(setNoOutOfAgendaItems(cityId, meetingId, true)).rejects.toMatchObject({ code: 'outOfAgendaItemsExist' })
            const next = await createUser('next@example.org')
            await clearItemEntry(cityId, meetingId, next.id, item1.id)
            expect(await prisma.decision.count({ where: { subjectId: item1.id } })).toBe(0)
            await clearItemEntry(cityId, meetingId, next.id, item2.id)
            expect((await prisma.subject.findUniqueOrThrow({ where: { id: item2.id } })).withdrawn).toBe(false)
            await removeOutOfAgendaItem(cityId, meetingId, officeItem.id)
            expect(await prisma.subject.count({ where: { id: officeItem.id } })).toBe(0)
        })
    })

    describe('the title follows a corrected agenda unless the office wrote it', () => {
        const rerunAgenda = () => rerunProcessAgenda([
            makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, agendaItemTitle: 'Διορθωμένος τίτλος' }),
            makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, agendaItemTitle: 'Θέμα 2' }),
        ])
        const subject = () => prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })
        const save = (over: Partial<SavedItem>) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: null, summary: null, result: 'unanimous', picks: [], ...over,
        })

        test.each([
            ['withdrawn', { withdrawn: true }, { withdrawn: true, noDecision: false }],
            ['no decision', { result: 'none' as const }, { withdrawn: false, noDecision: true }],
        ])('a mark of %s stays and does not hold the title', async (_, over, marks) => {
            await save(over)
            await rerunAgenda()
            expect(await subject()).toMatchObject({ agendaItemTitle: 'Διορθωμένος τίτλος', ...marks })
        })

        test('an undo of the entry does not make the title the office\'s', async () => {
            await save({ withdrawn: true })
            await clearItemEntry(cityId, meetingId, userId, item1.id)
            await rerunAgenda()
            expect((await subject()).agendaItemTitle).toBe('Διορθωμένος τίτλος')
        })

        test('an undo of the entry keeps a title that the office wrote', async () => {
            await save({ title: 'Ο τίτλος του γραφείου', decisionNumber: '11/2026' })
            await clearItemEntry(cityId, meetingId, userId, item1.id)
            await rerunAgenda()
            expect((await subject()).agendaItemTitle).toBe('Ο τίτλος του γραφείου')
        })

        test('an undo of the entry still holds the item against a re-run', async () => {
            await save({ withdrawn: true })
            await clearItemEntry(cityId, meetingId, userId, item1.id)
            await rerunProcessAgenda([makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, withdrawn: true })])
            expect((await subject()).withdrawn).toBe(false)
            await rerunProcessAgenda([makeSubject({ name: 'Άλλο θέμα', agendaItemIndex: 5 })])
            expect(await prisma.subject.count({ where: { id: item1.id } })).toBe(1)
        })
    })

    describe('an item that an arrival or a departure of the office names', () => {
        const found = (over: Partial<Parameters<typeof makeSubject>[0]> = {}) =>
            makeSubject({ id: 'task-id-1', name: 'Έκτακτο της περίληψης', agendaItemIndex: 'OUT_OF_AGENDA', ...over })
        const agenda = () => [
            makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1 }),
            makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2 }),
        ]
        // The council discussed item 1, then the out-of-agenda item, then item 2.
        let discussion: string[]
        beforeEach(async () => {
            const segment = await createSpeakerSegment(meetingId, cityId, { speakerTagId: (await createSpeakerTag()).id })
            discussion = []
            for (const startTimestamp of [0, 20, 40]) discussion.push((await createUtterance(segment.id, { startTimestamp, endTimestamp: startTimestamp + 10 })).id)
        })
        const summarize = (outOfAgenda: ReturnType<typeof makeSubject>) => saveSubjectsForMeeting([...agenda(), outOfAgenda], cityId, meetingId,
            [item1.id, outOfAgenda.id!, item2.id].map((subjectId, i) => ({ utteranceId: discussion[i], status: DiscussionStatus.SUBJECT_DISCUSSION, subjectId })))
        const outOfAgenda = () => prisma.subject.findMany({ where: { cityId, councilMeetingId: meetingId, nonAgendaReason: 'outOfAgenda' } })
        const manualEvents = () => prisma.attendanceEvent.findMany({ where: { cityId, councilMeetingId: meetingId, source: 'manual' }, select: { personId: true, anchorSubjectId: true } })
        const departsAt = (subjectId: string) => saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE', subjectId }] })
        const sentIds = async () => (await getSummarizeRequestBody(meetingId, cityId, [], undefined, { force: true })).existingSubjects.map(s => s.id)

        async function foundWithDeparture() {
            const foundId = (await summarize(found())).get('task-id-1')!
            await departsAt(foundId)
            return foundId
        }

        async function expectDepartureAt(subjectId: string) {
            expect((await outOfAgenda()).map(s => s.id)).toEqual([subjectId])
            expect(await manualEvents()).toEqual([{ personId: b.id, anchorSubjectId: subjectId }])
            const { attendance, issues } = await explainMeeting(cityId, meetingId)
            expect(Object.fromEntries(attendance.filter(r => r.personId === b.id).map(r => [r.subjectId, r.status])))
                .toEqual({ [item1.id]: 'PRESENT', [subjectId]: 'ABSENT', [item2.id]: 'ABSENT' })
            expect(issues.map(i => i.code)).not.toContain('UNPLACEABLE_ANCHOR')
        }

        test('a second summarize that names the row updates it in place, and its title follows the task', async () => {
            const foundId = await foundWithDeparture()
            expect(await sentIds()).toContain(foundId)
            await summarize(found({ id: foundId, name: 'Νέα διατύπωση', agendaItemTitle: 'Νέος τίτλος' }))
            await expectDepartureAt(foundId)
            expect((await outOfAgenda())[0]).toMatchObject({ name: 'Νέα διατύπωση', agendaItemTitle: 'Νέος τίτλος' })
        })

        test('a summarize that was sent before the departure returns the item under a new id, and the item stays one', async () => {
            const foundId = await foundWithDeparture()
            const ids = await summarize(found({ id: 'task-id-2', description: 'Η δεύτερη περίληψη.' }))
            await expectDepartureAt(foundId)
            expect((await outOfAgenda())[0].description).toBe('Η δεύτερη περίληψη.')
            expect(ids.get('task-id-2')).toBe(foundId)
        })

        test('a summarize that does not return the item keeps it, and an item that the office did not touch is replaced', async () => {
            const foundId = await foundWithDeparture()
            const untouched = await createSubject(meetingId, cityId, { name: 'Άλλο έκτακτο', nonAgendaReason: 'outOfAgenda' })
            expect(await sentIds()).not.toContain(untouched.id)
            const ids = await summarize(found({ id: 'task-id-3', name: 'Άλλο έκτακτο' }))
            expect(ids.get('task-id-3')).not.toBe(untouched.id)
            expect((await outOfAgenda()).map(s => s.id).sort()).toEqual([foundId, ids.get('task-id-3')].sort())
            expect(await manualEvents()).toEqual([{ personId: b.id, anchorSubjectId: foundId }])
        })

        test('a change that a document states does not hold the item', async () => {
            const foundId = (await summarize(found())).get('task-id-1')!
            await prisma.attendanceEvent.create({ data: { cityId, councilMeetingId: meetingId, personId: b.id, kind: 'DEPARTURE', anchorKind: 'SUBJECT', anchorSubjectId: foundId, rawText: 'Αποχώρησε', source: 'decision' } })
            await summarize(found())
            expect((await outOfAgenda()).map(s => s.id)).not.toContain(foundId)
        })

        test('a processAgenda that no longer lists the agenda item keeps it, and no task marks it withdrawn', async () => {
            await departsAt(item2.id)
            await rerunProcessAgenda([makeSubject({ name: 'Θέμα 1', agendaItemIndex: 1 })])
            expect(await manualEvents()).toEqual([{ personId: b.id, anchorSubjectId: item2.id }])
            await rerunSummarize([makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, withdrawn: true })])
            const { attendance } = await explainMeeting(cityId, meetingId)
            expect(attendance.find(r => r.personId === b.id && r.subjectId === item2.id)?.status).toBe('ABSENT')
        })

        test('a save of the attendance removes a change of the office that has no item', async () => {
            await departsAt(item2.id)
            await prisma.subject.delete({ where: { id: item2.id } })
            expect(await manualEvents()).toEqual([{ personId: b.id, anchorSubjectId: null }])
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [] })
            expect(await manualEvents()).toEqual([])
        })
    })

    test('a decision that a person linked by hand is not an entry', async () => {
        await saveDecision(cityId, meetingId, { subjectId: item1.id, pdfUrl: 'https://example.com/1.pdf', ada: 'ΑΔΑ-1', decisionNumber: '11/2026', createdById: userId })
        await expect(saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '99/2026', summary: null, result: 'unanimous', picks: [],
        })).rejects.toMatchObject({ code: 'fromDocument' })
        await expect(clearItemEntry(cityId, meetingId, userId, item1.id)).rejects.toMatchObject({ code: 'fromDocument' })
        await deleteDecision(item1.id)
        expect(await prisma.decision.count({ where: { subjectId: item1.id } })).toBe(0)
    })

    describe('an arrival or a departure at an item that the office then marks withdrawn', () => {
        let item3: { id: string }
        beforeEach(async () => { item3 = await createSubject(meetingId, cityId, { name: 'Θέμα 3', agendaItemIndex: 3 }) })

        const save = (subjectId: string, withdrawn = false) => saveItemEntry(cityId, meetingId, userId, {
            subjectId, title: null, withdrawn, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
        })
        const change = (kind: 'ARRIVAL' | 'DEPARTURE', subjectId: string) => ({ personId: b.id, kind, subjectId })
        const statusOfB = async () => Object.fromEntries((await explainMeeting(cityId, meetingId)).attendance
            .filter(r => r.personId === b.id).map(r => [r.subjectId, r.status]))
        const issueCodes = async () => (await explainMeeting(cityId, meetingId)).issues.map(i => i.code)

        test('a departure takes effect at the next item, and the withdrawn item has no attendance and no vote', async () => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [change('DEPARTURE', item2.id)] })
            await save(item3.id)
            await save(item2.id, true)
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item3.id]: 'ABSENT' })
            expect((await votesOf(item3.id)).map(([personId]) => personId)).toEqual([a.id, c.id].sort())
            expect((await explainMeeting(cityId, meetingId)).attendance.filter(r => r.subjectId === item2.id)).toEqual([])
            expect((await prisma.subjectAttendance.findFirstOrThrow({ where: { subjectId: item3.id, personId: b.id } })).status).toBe('ABSENT')
            expect(await votesOf(item2.id)).toEqual([])
            expect(await issueCodes()).not.toContain('UNPLACEABLE_ANCHOR')
        })

        test('a departure at the last item has no effect and raises no issue', async () => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [change('DEPARTURE', item3.id)] })
            await save(item3.id, true)
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item2.id]: 'PRESENT' })
            expect(await issueCodes()).not.toContain('UNPLACEABLE_ANCHOR')
        })

        test('a member who left at the withdrawn item and came back at the next one is present there', async () => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [change('DEPARTURE', item2.id), change('ARRIVAL', item3.id)] })
            await save(item2.id, true)
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item3.id]: 'PRESENT' })
            const codes = await issueCodes()
            expect(codes).not.toContain('UNPLACEABLE_ANCHOR')
            expect(codes).not.toContain('SOURCES_DISAGREE')
        })
    })

    describe('the mark at the start follows the changes in the order of discussion', () => {
        let item3: { id: string }
        beforeEach(async () => {
            item3 = await createSubject(meetingId, cityId, { name: 'Θέμα 3', agendaItemIndex: 3 })
            await prisma.administrativeBody.update({ where: { id: bodyId }, data: { decisionConventions: {
                version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
                statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only',
                mayorStatedSeparately: true, decisionNumbersFollowDiscussion: true, provenance: { source: 'manual' },
            } } })
        })

        /** Numbers the items in the order in which the body took them up. */
        const number = async (...items: Array<{ id: string }>) => {
            for (const [i, item] of items.entries()) await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item.id, title: null, withdrawn: false, decisionNumber: `${10 + i}/2026`, summary: null, result: 'majority',
                picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }],
            })
        }
        const withdraw = (item: { id: string }) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item.id, title: null, withdrawn: true, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
        })
        const change = (kind: 'ARRIVAL' | 'DEPARTURE', item: { id: string }) => ({ personId: b.id, kind, subjectId: item.id })
        const markOfB = (status: 'ABSENT' | 'PRESENT') => allPresent().map(r => (r.personId === b.id ? { ...r, status } : r))
        const statusOfB = async () => Object.fromEntries((await prisma.subjectAttendance.findMany({
            where: { personId: b.id, subject: { withdrawn: false } }, select: { subjectId: true, status: true },
        })).map(r => [r.subjectId, r.status]))
        const absentAtStart = async () => (await getMinutesData(cityId, meetingId)).absentMembers?.map(m => m.personId)
        const marks = async () => Object.fromEntries((await getMeetingEntry(cityId, meetingId)).rollCall.map(r => [r.personId, r.status]))

        test('order 3, 2, 1: a member who left at 2 and returned at 1 is present at item 3', async () => {
            // On the agenda the return at item 1 comes first, so the form marked the member absent.
            await saveAttendance(cityId, meetingId, userId, { rollCall: markOfB('ABSENT'), changes: [change('DEPARTURE', item2), change('ARRIVAL', item1)] })
            await number(item3, item2, item1)
            expect(await statusOfB()).toEqual({ [item3.id]: 'PRESENT', [item2.id]: 'ABSENT', [item1.id]: 'PRESENT' })
            expect((await votesOf(item3.id)).map(([personId]) => personId)).toContain(b.id)
            expect(await absentAtStart()).toEqual([])
            expect(await marks()).toEqual({ [a.id]: 'PRESENT', [b.id]: 'PRESENT', [c.id]: 'PRESENT' })
        })

        test('order 3, 1, 2: a member who left at 1 and returned at 2 is present at item 3, also when item 2 is then withdrawn', async () => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: markOfB('PRESENT'), changes: [change('DEPARTURE', item1), change('ARRIVAL', item2)] })
            await number(item3, item1, item2)
            await withdraw(item2)
            const entry = await getMeetingEntry(cityId, meetingId)
            expect(entry.discussionOrder.map(s => s.id)).toEqual([item3.id, item1.id, item2.id])
            // The place of an item with no number is an assumption.
            expect(entry).toMatchObject({ discussionOrderKnown: false, orderByNumbers: true })
            expect(entry.discussionOrder.filter(s => s.placeEstimated).map(s => s.id)).toEqual([item2.id])
            expect(await statusOfB()).toEqual({ [item3.id]: 'PRESENT', [item1.id]: 'ABSENT' })
            expect(await absentAtStart()).toEqual([])
        })

        test('order 2, 3, 1: a member who arrived at 3 and left at 1 is absent at item 2, and has no vote there', async () => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: markOfB('PRESENT'), changes: [change('ARRIVAL', item3), change('DEPARTURE', item1)] })
            await number(item2, item3, item1)
            expect(await statusOfB()).toEqual({ [item2.id]: 'ABSENT', [item3.id]: 'PRESENT', [item1.id]: 'ABSENT' })
            expect((await votesOf(item2.id)).map(([personId]) => personId)).toEqual([a.id, c.id].sort())
            expect(await absentAtStart()).toEqual([b.id])
            const entry = await getMeetingEntry(cityId, meetingId)
            expect(entry.discussionOrder).toEqual([item2, item3, item1].map(({ id }) => ({ id, withdrawn: false, placeEstimated: false })))
            expect(entry.discussionOrderKnown).toBe(true)
            expect(await marks()).toEqual({ [a.id]: 'PRESENT', [b.id]: 'ABSENT', [c.id]: 'PRESENT' })
        })

        test('the mark of the office decides for a member with no change, and where the only change has no effect', async () => {
            await saveAttendance(cityId, meetingId, userId, {
                rollCall: allPresent().map(r => (r.personId === c.id ? { ...r, status: 'ABSENT' as const } : r)), changes: [change('ARRIVAL', item3)],
            })
            await withdraw(item3)
            expect(await marks()).toEqual({ [a.id]: 'PRESENT', [b.id]: 'PRESENT', [c.id]: 'ABSENT' })
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item2.id]: 'PRESENT' })
            expect(await absentAtStart()).toEqual([c.id])
        })

        test('a member who left and came back at one item, and left later, was present at the start', async () => {
            await number(item1, item2, item3)
            await saveAttendance(cityId, meetingId, userId, { rollCall: markOfB('PRESENT'), changes: [change('DEPARTURE', item2), change('ARRIVAL', item2), change('DEPARTURE', item3)] })
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item2.id]: 'PRESENT', [item3.id]: 'ABSENT' })
            expect((await votesOf(item2.id)).map(([personId]) => personId)).toContain(b.id)
            expect(await absentAtStart()).toEqual([])
        })

        test.each([['PRESENT', []], ['ABSENT', ['b']]] as const)('the mark %s of the office decides for a member who left and came back at one item only', async (status, absent) => {
            await number(item1, item2, item3)
            await saveAttendance(cityId, meetingId, userId, { rollCall: markOfB(status), changes: [change('ARRIVAL', item2), change('DEPARTURE', item2)] })
            expect(await statusOfB()).toEqual({ [item1.id]: status, [item2.id]: status, [item3.id]: status })
            expect((await marks())[b.id]).toBe(status)
            expect(await absentAtStart()).toEqual(absent.map(() => b.id))
        })

        test('a member who left at a withdrawn item, and came back and left again at the next one, is absent there', async () => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: markOfB('PRESENT'), changes: [change('DEPARTURE', item2), change('ARRIVAL', item3), change('DEPARTURE', item3)] })
            await number(item1, item3)
            await withdraw(item2)
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item3.id]: 'ABSENT' })
            expect((await votesOf(item3.id)).map(([personId]) => personId)).not.toContain(b.id)
        })

        test('a member whom the roll call does not name, who left at a withdrawn item and came back at the next one, was present before it', async () => {
            await saveAttendance(cityId, meetingId, userId, {
                rollCall: allPresent().filter(r => r.personId !== b.id), changes: [change('DEPARTURE', item2), change('ARRIVAL', item3)],
            })
            await withdraw(item2)
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item3.id]: 'PRESENT' })
        })
    })

    describe('a save of the subjects derives the meeting again', () => {
        let item3: { id: string }
        beforeEach(async () => { item3 = await createSubject(meetingId, cityId, { name: 'Θέμα 3', agendaItemIndex: 3 }) })
        // A failure that no call used up must not reach the next test.
        afterEach(() => {
            jest.mocked(replaceDerivedRows).mockReset()
                .mockImplementation(jest.requireActual<typeof import('@/lib/db/derivationFacts')>('@/lib/db/derivationFacts').replaceDerivedRows)
        })

        const change = (kind: 'ARRIVAL' | 'DEPARTURE', item: { id: string }) => ({ personId: b.id, kind, subjectId: item.id })
        const attendance = (statusOfB: 'ABSENT' | 'PRESENT', ...changes: ReturnType<typeof change>[]) => saveAttendance(cityId, meetingId, userId, {
            rollCall: allPresent().map(r => (r.personId === b.id ? { ...r, status: statusOfB } : r)), changes,
        })
        /** The party of Αλεξίου and Βλάχος votes κατά at the item. */
        const enter = (item: { id: string }) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item.id, title: null, withdrawn: false, decisionNumber: null, summary: null, result: 'majority',
            picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }],
        })
        const statusOfB = async () => Object.fromEntries((await prisma.subjectAttendance.findMany({
            where: { personId: b.id, subject: { councilMeetingId: meetingId } }, select: { subjectId: true, status: true },
        })).map(r => [r.subjectId, r.status]))
        /** The members that the minutes print as absent at the start, and those with κατά at the item. */
        const minutes = async (item: { id: string }) => {
            const data = await getMinutesData(cityId, meetingId)
            return {
                absentAtStart: data.absentMembers?.map(m => m.personId),
                against: data.subjects.find(s => s.subjectId === item.id)?.voteResult?.againstMembers.map(m => m.personId).sort(),
            }
        }
        const agenda = () => [item1, item2, item3].map(({ id }, i) => makeSubject({ id, name: `Θέμα ${i + 1}`, agendaItemIndex: i + 1 }))
        /** A result of summarize in which the body discussed the items in the given order. */
        const summaryOf = async (subjects: ReturnType<typeof makeSubject>[], order: string[]) => {
            const segment = await createSpeakerSegment(meetingId, cityId, { speakerTagId: (await createSpeakerTag()).id })
            const utteranceDiscussionStatuses = []
            for (const [i, subjectId] of order.entries()) {
                const { id } = await createUtterance(segment.id, { startTimestamp: i * 10, endTimestamp: i * 10 + 9 })
                utteranceDiscussionStatuses.push({ utteranceId: id, status: DiscussionStatus.SUBJECT_DISCUSSION, subjectId })
            }
            return makeSummarizeResult({ subjects, utteranceDiscussionStatuses })
        }
        const summarize = async (subjects: ReturnType<typeof makeSubject>[], order: string[]) =>
            handleSummarizeResult((await createTaskStatus(meetingId, cityId, { type: 'summarize' })).id, await summaryOf(subjects, order))
        /** On the agenda the return at item 1 comes first, so the form marked the member absent at the start. */
        const leftAt2AndReturnedAt1 = async () => {
            await enter(item3)
            await attendance('ABSENT', change('DEPARTURE', item2), change('ARRIVAL', item1))
        }
        const replacedTranscript = {
            videoUrl: 'https://example.com/v.mp4', audioUrl: 'https://example.com/a.mp3', muxPlaybackId: 'mux',
            transcript: { transcription: { utterances: [{ start: 0, end: 1, speaker: 0, text: 'Καλησπέρα', drift: 0 }], speakers: [{ speaker: 0, match: null, confidence: {} }] } },
        } as unknown as Parameters<typeof handleTranscribeResult>[1]

        test('summarize gives the order 3, 2, 1: the member who left at 2 and returned at 1 is present at item 3 and votes there, as the minutes say', async () => {
            await leftAt2AndReturnedAt1()
            await summarize(agenda(), [item3.id, item2.id, item1.id])
            expect(await statusOfB()).toEqual({ [item3.id]: 'PRESENT', [item2.id]: 'ABSENT', [item1.id]: 'PRESENT' })
            expect(await votesOf(item3.id)).toEqual([[a.id, 'AGAINST', 'manual'], [b.id, 'AGAINST', 'manual'], [c.id, 'FOR', 'decision']].sort())
            expect(await minutes(item3)).toEqual({ absentAtStart: [], against: [a.id, b.id].sort() })
        })

        test('an out-of-agenda item that summarize finds has the attendance of the office', async () => {
            await attendance('PRESENT', change('DEPARTURE', item2))
            await summarize([...agenda(), makeSubject({ id: 'found', name: 'Έκτακτο', agendaItemIndex: 'OUT_OF_AGENDA' })], [item1.id, item2.id, 'found', item3.id])
            const found = await prisma.subject.findFirstOrThrow({ where: { councilMeetingId: meetingId, nonAgendaReason: 'outOfAgenda' }, include: { attendance: true } })
            expect(Object.fromEntries(found.attendance.map(r => [r.personId, r.status]))).toEqual({ [a.id]: 'PRESENT', [b.id]: 'ABSENT', [c.id]: 'PRESENT' })
        })

        test('an item that the body discussed together with another takes the place of the other', async () => {
            await attendance('PRESENT', change('DEPARTURE', item3))
            const [first, ...rest] = agenda()
            await summarize([{ ...first, discussedIn: item3.id }, ...rest], [item3.id, item2.id])
            expect(await statusOfB()).toEqual({ [item3.id]: 'ABSENT', [item1.id]: 'ABSENT', [item2.id]: 'ABSENT' })
        })

        test('an agenda that swaps items 1 and 2 moves the attendance', async () => {
            await enter(item1)
            await attendance('PRESENT', change('DEPARTURE', item2))
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item2.id]: 'ABSENT', [item3.id]: 'ABSENT' })
            await rerunProcessAgenda([
                makeSubject({ name: 'Θέμα 2', agendaItemIndex: 1 }), makeSubject({ name: 'Θέμα 1', agendaItemIndex: 2 }), makeSubject({ name: 'Θέμα 3', agendaItemIndex: 3 }),
            ])
            expect(await statusOfB()).toEqual({ [item2.id]: 'ABSENT', [item1.id]: 'ABSENT', [item3.id]: 'ABSENT' })
            expect((await votesOf(item1.id)).map(([personId]) => personId)).toEqual([a.id, c.id].sort())
            expect((await minutes(item1)).against).toEqual([a.id])
        })

        test('a transcript that replaces the old one takes its order away', async () => {
            await attendance('PRESENT', change('DEPARTURE', item2))
            await summarize(agenda(), [item2.id, item1.id, item3.id])
            expect((await statusOfB())[item1.id]).toBe('ABSENT')
            const task = await createTaskStatus(meetingId, cityId, { type: 'transcribe' })
            await handleTranscribeResult(task.id, replacedTranscript, { force: true })
            expect(await statusOfB()).toEqual({ [item1.id]: 'PRESENT', [item2.id]: 'ABSENT', [item3.id]: 'ABSENT' })
        })

        test('the rows are written before the pages refresh and before the minutes are sent', async () => {
            await leftAt2AndReturnedAt1()
            for (const mock of [replaceDerivedRows, revalidateTag, after]) jest.mocked(mock).mockClear()
            await summarize(agenda(), [item3.id, item2.id, item1.id])
            const [written] = jest.mocked(replaceDerivedRows).mock.invocationCallOrder
            expect(written).toBeLessThan(jest.mocked(revalidateTag).mock.invocationCallOrder[0])
            expect(written).toBeLessThan(jest.mocked(after).mock.invocationCallOrder[0])
        })

        test.each(['summarize', 'processAgenda'] as const)('a derivation that throws does not fail %s: the subjects are saved and the rows stay', async type => {
            await leftAt2AndReturnedAt1()
            const rows = await statusOfB()
            const task = await createTaskStatus(meetingId, cityId, { type })
            const logged = jest.spyOn(console, 'error').mockImplementation(() => {})
            jest.mocked(replaceDerivedRows).mockRejectedValueOnce(new Error('connection lost'))
            const subjects = agenda().map(s => ({ ...s, description: 'Νέα περιγραφή' }))
            if (type === 'summarize') {
                await handleTaskUpdate(task.id, { status: 'success', stage: '', progressPercent: 100, version: undefined, result: await summaryOf(subjects, [item3.id, item2.id, item1.id]) }, handleSummarizeResult)
            } else {
                await handleTaskUpdate(task.id, { status: 'success', stage: '', progressPercent: 100, version: undefined, result: makeProcessAgendaResult(subjects) }, handleProcessAgendaResult)
            }
            expect(logged).toHaveBeenCalledWith(expect.stringContaining('Re-derive'), expect.objectContaining({ message: 'connection lost' }))
            logged.mockRestore()
            expect(await prisma.taskStatus.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'succeeded', failureReason: null })
            expect((await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).description).toBe('Νέα περιγραφή')
            expect(await statusOfB()).toEqual(rows)
        })

        test('a refusal keeps the rows of the documents', async () => {
            await prisma.meetingAttendance.deleteMany({ where: { councilMeetingId: meetingId } })
            await prisma.decision.create({ data: { subjectId: item1.id, pdfUrl: 'https://example.com/old.pdf' } })
            await prisma.subjectVote.create({ data: { subjectId: item1.id, personId: a.id, voteType: 'FOR', source: 'decision' } })
            await prisma.meetingAttendance.create({ data: { cityId, councilMeetingId: meetingId, personId: a.id, status: 'PRESENT', source: 'decision' } })
            const orderBy = { id: 'asc' as const }
            const rows = () => Promise.all([prisma.subjectVote.findMany({ orderBy }), prisma.subjectAttendance.findMany({ orderBy }), prisma.meetingAttendance.findMany({ orderBy })])
            const before = await rows()
            expect(before.map(of => of.length)).toEqual([1, 6, 1])
            await summarize(agenda(), [item3.id, item2.id, item1.id])
            await rerunProcessAgenda(agenda())
            expect(await rows()).toEqual(before)
        })

        describe('when the run deletes an item with a linked document', () => {
            const outOfAgenda = (id: string) => makeSubject({ id, name: 'Έκτακτο', agendaItemIndex: 'OUT_OF_AGENDA' })
            const found = () => prisma.subject.findFirstOrThrow({ where: { councilMeetingId: meetingId, nonAgendaReason: 'outOfAgenda' } })
            const page = (subjectId: string, over: Omit<Parameters<typeof makeExtractedDecision>[0], 'subjectId'> = {}) =>
                makeExtractedDecision({ subjectId, rollCallPresent: [a.id, b.id, c.id], voteResult: 'Ομόφωνα', ...over })
            const read = async (pages: ReturnType<typeof page>[]) => {
                const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
                await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                    matches: pages.map(({ subjectId }) => makePollDecisionsMatch({ subjectId, ada: `ΑΔΑ-${subjectId}`, pdfUrl: `https://example.com/${subjectId}.pdf` })),
                    extractions: { decisions: pages, warnings: [] },
                }))
            }
            const facts = async () => ({
                rollCall: await prisma.meetingAttendance.count({ where: { cityId, councilMeetingId: meetingId } }),
                ofB: await statusOfB(),
                votes: Object.fromEntries(await Promise.all([item1, item2, item3].map(async ({ id }) => [id, await votesOf(id)] as const))),
            })
            /** The body discussed the out-of-agenda item first, and only its page says that Βλάχος left at it. */
            const onlyItsPageSaysThatBLeft = async (others: { id: string }[]) => {
                await prisma.meetingAttendance.deleteMany({ where: { councilMeetingId: meetingId } })
                await summarize([...agenda(), outOfAgenda('first')], ['first', item1.id, item2.id, item3.id])
                const x = await found()
                await read([
                    page(x.id, { subjectInfo: { number: 1, isOutOfAgenda: true }, attendanceChanges: [{
                        personId: b.id, name: 'Βλάχος Βασίλης', type: 'departure', reportingPdfCount: 1, totalPdfCount: 1,
                        rawText: 'αποχώρησε κατά τη συζήτηση του παρόντος θέματος',
                        anchor: { kind: 'subject', agendaItemIndex: null, nonAgendaReason: null, decisionNumber: null, subjectId: x.id, phase: null, timing: 'during' },
                    }] }),
                    ...others.map(({ id }, i) => page(id, { subjectInfo: { number: i + 1, isOutOfAgenda: false } })),
                ])
                return x
            }

            test('the member whom only that document has out stays out of the other items, with no vote', async () => {
                const x = await onlyItsPageSaysThatBLeft([item1, item2, item3])
                const before = await facts()
                for (const { id } of [item1, item2, item3]) {
                    expect(before.ofB[id]).toBe('ABSENT')
                    expect(before.votes[id].map(row => row[0])).toEqual([a.id, c.id].sort())
                }
                const warned = jest.spyOn(console, 'warn').mockImplementation(() => {})
                await summarize([...agenda(), outOfAgenda('second')], ['second', item1.id, item2.id, item3.id])
                expect(warned).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${cityId}/${meetingId} is not derived again.*${x.id}`)))
                warned.mockRestore()
                const y = await found()
                expect(y.id).not.toBe(x.id)
                const { [x.id]: _deleted, ...ofB } = before.ofB
                expect(await facts()).toEqual({ ...before, ofB })
            })

            test('the attendance that comes from that document alone stays', async () => {
                const x = await onlyItsPageSaysThatBLeft([])
                const { [x.id]: _deleted, ...ofB } = (await facts()).ofB
                expect(ofB).toEqual({ [item1.id]: 'ABSENT', [item2.id]: 'ABSENT', [item3.id]: 'ABSENT' })
                await summarize([...agenda(), outOfAgenda('second')], ['second', item1.id, item2.id, item3.id])
                expect(await facts()).toMatchObject({ rollCall: 3, ofB })
            })

            test('also in processAgenda, with a document that nobody read', async () => {
                await attendance('PRESENT', change('DEPARTURE', item2))
                await prisma.decision.create({ data: { subjectId: item3.id, pdfUrl: 'https://example.com/3.pdf' } })
                const swapped = () => [makeSubject({ name: 'Θέμα 2', agendaItemIndex: 1 }), makeSubject({ name: 'Θέμα 1', agendaItemIndex: 2 })]
                await rerunProcessAgenda(swapped())
                expect(await prisma.subject.findUnique({ where: { id: item3.id } })).toBeNull()
                expect((await statusOfB())[item1.id]).toBe('PRESENT')
                // The next run deletes nothing, so the attendance follows the new order.
                await rerunProcessAgenda(swapped())
                expect((await statusOfB())[item1.id]).toBe('ABSENT')
            })
        })

        test('a meeting with no entry and no document gets no row', async () => {
            await prisma.meetingAttendance.deleteMany({ where: { councilMeetingId: meetingId } })
            await prisma.subjectAttendance.deleteMany({ where: { subject: { councilMeetingId: meetingId } } })
            await summarize(agenda(), [item3.id, item2.id, item1.id])
            expect(await Promise.all([
                prisma.subjectVote.count(), prisma.subjectAttendance.count(), prisma.meetingAttendance.count(), prisma.attendanceEvent.count(),
            ])).toEqual([0, 0, 0, 0])
        })
    })

    describe('with no numbers and no transcript, the order starts from the Πίνακας: the out-of-agenda items first, as they were added', () => {
        const change = (kind: 'ARRIVAL' | 'DEPARTURE', item: { id: string }) => ({ personId: b.id, kind, subjectId: item.id })
        const attendance = (statusOfB: 'ABSENT' | 'PRESENT', ...changes: ReturnType<typeof change>[]) => saveAttendance(cityId, meetingId, userId, {
            rollCall: allPresent().map(r => (r.personId === b.id ? { ...r, status: statusOfB } : r)), changes,
        })
        const save = (item: { id: string }, title: string | null = null) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item.id, title, withdrawn: false, decisionNumber: null, summary: null, result: 'majority',
            picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }],
        })
        const statusOfB = async () => Object.fromEntries((await prisma.subjectAttendance.findMany({
            where: { personId: b.id, subject: { councilMeetingId: meetingId } }, select: { subjectId: true, status: true },
        })).map(r => [r.subjectId, r.status]))
        const markOfB = async () => (await getMeetingEntry(cityId, meetingId)).rollCall.find(r => r.personId === b.id)?.status
        const absentAtStart = async () => (await getMinutesData(cityId, meetingId)).absentMembers?.map(m => m.personId)
        /** The items as each reader has them: the form, the derivation, the minutes, the Word file of the Πίνακας and the page. */
        const orders = async () => ({
            form: (await getMeetingEntry(cityId, meetingId)).discussionOrder.map(s => s.id),
            derivation: (await loadDerivationInput(cityId, meetingId)).subjects.map(s => s.id),
            minutes: (await getMinutesData(cityId, meetingId)).subjects.map(s => s.subjectId),
            wordFile: (await getDecisionsTableData(cityId, meetingId)).table.rows.map(row => row.subject.id),
            page: orderRecordSubjects(await getSubjectsForMeeting(cityId, meetingId)).map(s => s.id),
        })
        const everywhere = (...items: Array<{ id: string }>) => {
            const ids = items.map(item => item.id)
            return { form: ids, derivation: ids, minutes: ids, wordFile: ids, page: ids }
        }

        test('a member who left at item 2 is present at the out-of-agenda item and has the vote of the party there', async () => {
            const x = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο')
            await attendance('PRESENT', change('DEPARTURE', item2))
            await save(x)
            expect(await statusOfB()).toEqual({ [x.id]: 'PRESENT', [item1.id]: 'PRESENT', [item2.id]: 'ABSENT' })
            expect(await votesOf(x.id)).toEqual([[a.id, 'AGAINST', 'manual'], [b.id, 'AGAINST', 'manual'], [c.id, 'FOR', 'decision']].sort())
            expect(await orders()).toEqual(everywhere(x, item1, item2))
            expect((await getMeetingEntry(cityId, meetingId)).discussionOrderKnown).toBe(false)
            expect((await getMinutesData(cityId, meetingId)).discussionOrderLabel).toBeNull()
        })

        test('a member who arrived at item 1 is absent at the out-of-agenda item', async () => {
            const x = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο')
            await attendance('ABSENT', change('ARRIVAL', item1))
            await save(x)
            expect(await statusOfB()).toEqual({ [x.id]: 'ABSENT', [item1.id]: 'PRESENT', [item2.id]: 'PRESENT' })
            expect((await votesOf(x.id)).map(([personId]) => personId)).toEqual([a.id, c.id].sort())
        })

        test('a member who left at the out-of-agenda item and returned at item 2 is present at the start, in the form and in the minutes', async () => {
            const x = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο')
            await attendance('PRESENT', change('DEPARTURE', x), change('ARRIVAL', item2))
            expect(await markOfB()).toBe('PRESENT')
            expect(await absentAtStart()).toEqual([])
            expect(await statusOfB()).toEqual({ [x.id]: 'ABSENT', [item1.id]: 'ABSENT', [item2.id]: 'PRESENT' })
        })

        test('a save of the first of two out-of-agenda items does not move it after the second', async () => {
            const x1 = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο 1')
            const x2 = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο 2')
            await attendance('PRESENT', change('DEPARTURE', x2))
            // The rows of another meeting fill the page of the table, so an update of X1 writes its row after the row of X2.
            await createMeeting(cityId, { id: 'other', administrativeBodyId: bodyId, dateTime: new Date('2026-10-02T16:00:00Z') })
            for (let i = 0; i < 60; i++) await createSubject('other', cityId, { name: `Άλλο ${i} ${'λέξη '.repeat(20)}`, agendaItemIndex: i + 1 })
            for (let i = 0; i < 5; i++) {
                await save(x1, `Έκτακτο 1 ${'τίτλος '.repeat(20)}${i}`)
                expect(await orders()).toEqual(everywhere(x1, x2, item1, item2))
                expect((await statusOfB())[x1.id]).toBe('PRESENT')
                expect(await votesOf(x1.id)).toContainEqual([b.id, 'AGAINST', 'manual'])
            }
        })

        test('the time of creation gives the order of the out-of-agenda items, and the id when the times are equal', async () => {
            const at = (seconds: number) => new Date(Date.UTC(2026, 9, 1, 17, 0, seconds))
            const add = (id: string, createdAt: Date) => prisma.subject.create({
                data: { id, cityId, councilMeetingId: meetingId, name: id, description: '', nonAgendaReason: 'outOfAgenda', createdAt }, select: { id: true },
            })
            const third = await add('c-third', at(1)), second = await add('b-second', at(1)), first = await add('z-first', at(0))
            expect(await orders()).toEqual(everywhere(first, second, third, item1, item2))
        })
    })

    describe('the list of out-of-agenda items', () => {
        test('the office adds and removes its items, or marks that there are none, only before a summarize', async () => {
            const item = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο')
            await expect(setNoOutOfAgendaItems(cityId, meetingId, true)).rejects.toMatchObject({ code: 'outOfAgendaItemsExist' })
            await removeOutOfAgendaItem(cityId, meetingId, item.id)
            await setNoOutOfAgendaItems(cityId, meetingId, true)
            expect((await getSummarizeRequestBody(meetingId, cityId, [])).outOfAgendaComplete).toBe(true)

            // A summarize that failed, or that a person stopped, wrote nothing.
            await createTaskStatus(meetingId, cityId, { type: 'summarize', status: 'failed' })
            await createTaskStatus(meetingId, cityId, { type: 'summarize', status: 'cancelled' })
            await setNoOutOfAgendaItems(cityId, meetingId, false)
            await setNoOutOfAgendaItems(cityId, meetingId, true)

            await createTaskStatus(meetingId, cityId, { type: 'summarize', status: 'succeeded' })
            await expect(addOutOfAgendaItem(cityId, meetingId, userId, 'Αργότερα')).rejects.toMatchObject({ code: 'summarizeRan' })
            await expect(setNoOutOfAgendaItems(cityId, meetingId, false)).rejects.toMatchObject({ code: 'summarizeRan' })
            expect((await getMeetingEntry(cityId, meetingId)).noOutOfAgendaItems).toBe(true)
        })

        describe('with an arrival or a departure at the item that the office removes', () => {
            // Out-of-agenda items come first: Πρώτο, Δεύτερο, item 1, item 2.
            let first: { id: string }, second: { id: string }
            beforeEach(async () => {
                first = await addOutOfAgendaItem(cityId, meetingId, userId, 'Πρώτο')
                second = await addOutOfAgendaItem(cityId, meetingId, userId, 'Δεύτερο')
            })
            const change = (kind: 'ARRIVAL' | 'DEPARTURE', item: { id: string }) => ({ personId: b.id, kind, subjectId: item.id })
            const save = (status: 'PRESENT' | 'ABSENT', ...changes: ReturnType<typeof change>[]) =>
                saveAttendance(cityId, meetingId, userId, { rollCall: allPresent().map(r => (r.personId === b.id ? { ...r, status } : r)), changes })
            const enter = (item: { id: string }) => saveItemEntry(cityId, meetingId, userId, {
                subjectId: item.id, title: null, withdrawn: false, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
            })
            const statusOfB = async () => Object.fromEntries((await explainMeeting(cityId, meetingId)).attendance.filter(r => r.personId === b.id).map(r => [r.subjectId, r.status]))
            const markOfB = async () => (await getMeetingEntry(cityId, meetingId)).rollCall.find(r => r.personId === b.id)?.status

            test('the member who arrived there is present at the items after it, and votes', async () => {
                await save('ABSENT', change('ARRIVAL', second))
                await enter(item1)
                await removeOutOfAgendaItem(cityId, meetingId, second.id)
                expect(await statusOfB()).toEqual({ [first.id]: 'ABSENT', [item1.id]: 'PRESENT', [item2.id]: 'PRESENT' })
                expect((await votesOf(item1.id)).map(([personId]) => personId)).toContain(b.id)
                expect(await prisma.attendanceEvent.findMany({ select: { anchorSubjectId: true, rawText: true } })).toEqual([{ anchorSubjectId: item1.id, rawText: 'Προσήλθε κατά το θέμα «Θέμα 1»' }])
            })

            test('the member who left there and came back at the next item keeps the mark at the start', async () => {
                // The mark was saved in an order that a later number or transcript changed.
                await save('ABSENT', change('DEPARTURE', second), change('ARRIVAL', item1))
                await removeOutOfAgendaItem(cityId, meetingId, second.id)
                expect(await markOfB()).toBe('PRESENT')
                expect(await statusOfB()).toEqual({ [first.id]: 'PRESENT', [item1.id]: 'PRESENT', [item2.id]: 'PRESENT' })
            })

            test('a change at the last item of the discussion goes with it, and the member stays where they were', async () => {
                const list = [first, item1, item2, second]
                await prisma.administrativeBody.update({ where: { id: bodyId }, data: { decisionConventions: {
                    version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
                    statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only',
                    mayorStatedSeparately: true, decisionNumbersFollowDiscussion: true, provenance: { source: 'manual' },
                } } })
                for (const [i, item] of list.entries()) await saveItemEntry(cityId, meetingId, userId, {
                    subjectId: item.id, title: null, withdrawn: false, decisionNumber: `${10 + i}/2026`, summary: null, result: 'unanimous', picks: [],
                })
                await save('ABSENT', change('ARRIVAL', second))
                await removeOutOfAgendaItem(cityId, meetingId, second.id)
                expect(await prisma.attendanceEvent.count()).toBe(0)
                expect(await statusOfB()).toEqual({ [first.id]: 'ABSENT', [item1.id]: 'ABSENT', [item2.id]: 'ABSENT' })
            })
        })

        test('an item that a task marked as not accepted is withdrawn once the office says so', async () => {
            const item = await createSubject(meetingId, cityId, { name: 'Έκτακτο', nonAgendaReason: 'outOfAgenda', withdrawn: true })
            const word = async () => {
                const row = (await getDecisionsTableData(cityId, meetingId)).table.rows.find(r => r.subject.id === item.id)!
                return wordCellLines(row)
            }
            expect(await word()).toEqual(['Δεν εγκρίθηκε'])
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item.id, title: null, withdrawn: true, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
            })
            expect(await word()).toEqual(['Αποσύρθηκε'])
            expect(await prisma.subject.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ withdrawnOrNoDecisionSetByOffice: true, editedById: userId })
        })

        test('the office cannot remove its item once a summarize started', async () => {
            const item = await addOutOfAgendaItem(cityId, meetingId, userId, 'Έκτακτο')
            await createTaskStatus(meetingId, cityId, { type: 'summarize', status: 'pending' })
            await expect(removeOutOfAgendaItem(cityId, meetingId, item.id)).rejects.toMatchObject({ code: 'summarizeRan' })
            expect(await prisma.subject.count({ where: { id: item.id } })).toBe(1)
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

    describe('an item with a read document that the office marks «no decision»', () => {
        const save = (over: Partial<SavedItem> = {}) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'unanimous', picks: [], ...over,
        })
        const differences = async () => (await explainMeeting(cityId, meetingId)).issues
            .flatMap(i => (i.code === 'ENTRY_DISAGREES' && i.subjectId === item1.id ? [i.params] : []))
        const documentVotes = () => [[a.id, 'FOR', 'decision'], [b.id, 'FOR', 'decision'], [c.id, 'AGAINST', 'decision']].sort()

        beforeEach(async () => {
            await save()
            const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
            await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' })],
                extractions: {
                    decisions: [makeExtractedDecision({
                        subjectId: item1.id, rollCallPresent: [a.id, b.id, c.id], decisionNumber: '12/2026',
                        voteResult: 'Κατά πλειοψηφία', voteDetails: [{ personId: c.id, name: 'Γεωργίου Γιώργος', vote: 'AGAINST' }],
                    })],
                    warnings: [],
                },
            }))
            await save({ result: 'none' })
        })

        test('has no votes, and one issue says that the document states a vote', async () => {
            expect(await votesOf(item1.id)).toEqual([])
            expect(await differences()).toEqual([{ kind: 'noDecision' }])
        })

        test('derives the votes of the entry again after a change back to a decision', async () => {
            await save({ result: 'majority', picks: [{ kind: 'person', personId: b.id, vote: 'AGAINST' }] })
            expect(await votesOf(item1.id)).toEqual([[a.id, 'FOR', 'decision'], [b.id, 'AGAINST', 'manual'], [c.id, 'FOR', 'decision']].sort())
            expect((await differences()).map(params => params.kind)).not.toContain('noDecision')
        })

        test('derives the votes of the document after an undo of the entry', async () => {
            await clearItemEntry(cityId, meetingId, userId, item1.id)
            expect(await votesOf(item1.id)).toEqual(documentVotes())
            expect(await differences()).toEqual([])
        })
    })

    describe('more κατά than υπέρ in the entry is a rejected item (G19)', () => {
        const party = (vote: 'AGAINST' | 'ABSTAIN') => ({ kind: 'party' as const, partyId: partyAB.id, vote })
        const person = (personId: string, vote: 'AGAINST' | 'ABSTAIN') => ({ kind: 'person' as const, personId, vote })
        const save = (picks: SavedItem['picks']) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority', picks,
        })
        const row = async () => (await getDecisionsTableData(cityId, meetingId)).table.rows.find(r => r.subject.id === item1.id)

        test('two κατά, one υπέρ', async () => {
            await save([party('AGAINST')])
            expect(await row()).toMatchObject({ result: 'rejected', voteCounts: { forCount: 1, againstCount: 2 } })
        })

        test('all κατά', async () => {
            await save([party('AGAINST'), person(c.id, 'AGAINST')])
            expect(await row()).toMatchObject({ result: 'rejected', voteCounts: { forCount: 0, againstCount: 3 } })
        })

        test('one κατά, the rest λευκό', async () => {
            await save([party('ABSTAIN'), person(c.id, 'AGAINST')])
            expect(await row()).toMatchObject({ result: 'rejected', voteCounts: { forCount: 0, againstCount: 1, abstainCount: 2 } })
        })

        test('a derivation that an unread document stops writes no υπέρ, and does not make an approved item rejected', async () => {
            await prisma.decision.create({ data: { subjectId: item2.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' } })
            await prisma.subjectVote.create({ data: { subjectId: item2.id, personId: c.id, voteType: 'FOR', source: 'decision' } })
            await save([person(c.id, 'AGAINST')])
            expect(await votesOf(item1.id)).toEqual([[c.id, 'AGAINST', 'manual']])
            expect(await row()).toMatchObject({ result: 'majority', voteCounts: { forCount: 2, againstCount: 1 } })
        })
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

    describe('the attendance of a wrong document that was the only one of its meeting', () => {
        const link = async (subjectId: string) => {
            const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
            await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                matches: [makePollDecisionsMatch({ subjectId, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' })],
                extractions: {
                    decisions: [makeExtractedDecision({ subjectId, rollCallPresent: [a.id, b.id, c.id], decisionNumber: '12/2026', voteResult: 'Ομόφωνα' })],
                    warnings: [],
                },
            }))
        }
        const enter = (subjectId: string) => saveItemEntry(cityId, meetingId, userId, {
            subjectId, title: null, withdrawn: false, decisionNumber: '13/2026', summary: null, result: 'majority', picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
        })
        const ofDocuments = async () => ({
            rollCall: await prisma.meetingAttendance.count({ where: { cityId, councilMeetingId: meetingId, source: 'decision' } }),
            atItems: await prisma.subjectAttendance.count({ where: { subject: { cityId, councilMeetingId: meetingId }, source: 'decision' } }),
        })
        const attendance = () => ({ rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE' as const, subjectId: item2.id }] })

        beforeEach(async () => {
            // The office entered no attendance.
            await prisma.meetingAttendance.deleteMany({ where: { cityId, councilMeetingId: meetingId } })
        })

        test.each(['on another item', 'on the item that the office entered'])('goes with the document %s, and the office enters its own', async where => {
            if (where === 'on another item') {
                await link(item1.id)
                await enter(item2.id)
            } else {
                await enter(item1.id)
                await link(item1.id)
            }
            expect(await ofDocuments()).toEqual({ rollCall: 3, atItems: 6 })
            await expect(saveAttendance(cityId, meetingId, userId, attendance())).rejects.toMatchObject({ code: 'fromDocument' })

            await unlinkDecision(cityId, meetingId, item1.id)
            expect(await ofDocuments()).toEqual({ rollCall: 0, atItems: 0 })
            // The vote that the office named stays.
            const entered = where === 'on another item' ? item2.id : item1.id
            expect(await votesOf(entered)).toEqual([[c.id, 'AGAINST', 'manual']])
            await saveAttendance(cityId, meetingId, userId, attendance())
            expect((await getMeetingEntry(cityId, meetingId)).rollCall).toHaveLength(3)
        })

        test('stays while another document is linked, also an old one with no reading and one of a withdrawn item', async () => {
            await link(item1.id)
            await prisma.decision.create({ data: { subjectId: item2.id, ada: 'ΑΔΑ-2', pdfUrl: 'https://example.com/2.pdf' } })
            await prisma.subjectVote.create({ data: { subjectId: item2.id, personId: c.id, voteType: 'FOR', source: 'decision' } })
            await prisma.subject.update({ where: { id: item2.id }, data: { withdrawn: true } })
            const before = await ofDocuments()
            await unlinkDecision(cityId, meetingId, item1.id)
            expect((await ofDocuments()).rollCall).toBe(before.rollCall)
            await prisma.subject.update({ where: { id: item2.id }, data: { withdrawn: false } })
            await rederiveMeetingQuietly(cityId, meetingId)
            expect((await ofDocuments()).rollCall).toBe(before.rollCall)
            expect(await votesOf(item2.id)).toContainEqual([c.id, 'FOR', 'decision'])
        })
    })

    describe('the title of an item whose decision came from a document only', () => {
        const officeTitle = 'Ο τίτλος του γραφείου'
        const subject = () => prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })
        /** Everything that the document gave: the decision, the votes, the attendance, and the row of the πίνακας without its title. */
        const documentFacts = async () => {
            const row = (await getDecisionsTableData(cityId, meetingId)).table.rows.find(r => r.subject.id === item1.id)!
            return {
                decision: await prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } }),
                votes: await prisma.subjectVote.findMany({ where: { subject: { councilMeetingId: meetingId } }, orderBy: { id: 'asc' } }),
                attendance: await prisma.subjectAttendance.findMany({ where: { subject: { councilMeetingId: meetingId } }, orderBy: { id: 'asc' } }),
                rollCall: await prisma.meetingAttendance.findMany({ where: { cityId, councilMeetingId: meetingId }, orderBy: { id: 'asc' } }),
                result: row.result, voteCounts: row.voteCounts,
            }
        }

        beforeEach(async () => {
            await prisma.meetingAttendance.deleteMany({ where: { cityId, councilMeetingId: meetingId } })
            const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
            await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: 'ΑΔΑ-1', pdfUrl: 'https://example.com/1.pdf' })],
                extractions: {
                    decisions: [makeExtractedDecision({
                        subjectId: item1.id, rollCallPresent: [a.id, b.id, c.id], decisionNumber: '12/2026', voteResult: 'Ομόφωνα',
                    })],
                    warnings: [],
                },
            }))
        })

        test('the office renames it, and the decision, the votes and the attendance do not change', async () => {
            const before = await documentFacts()
            expect(before.votes).toHaveLength(3)
            expect(before.attendance.length).toBeGreaterThan(0)
            // The whole entry stays refused: the title has a save of its own.
            await expect(saveItemEntry(cityId, meetingId, userId, {
                subjectId: item1.id, title: officeTitle, withdrawn: false, decisionNumber: '12/2026', summary: null, result: 'unanimous', picks: [],
            })).rejects.toMatchObject({ code: 'fromDocument' })

            await saveItemTitle(cityId, meetingId, userId, item1.id, officeTitle)
            expect(await subject()).toMatchObject({ agendaItemTitle: officeTitle, titleSetByOffice: true, editedById: userId, withdrawnOrNoDecisionSetByOffice: false })
            expect((await getDecisionsTableData(cityId, meetingId)).table.rows.find(r => r.subject.id === item1.id)!.subject.name).toBe(officeTitle)
            expect(await documentFacts()).toEqual(before)
        })

        test('a later processAgenda keeps the title', async () => {
            await saveItemTitle(cityId, meetingId, userId, item1.id, officeTitle)
            await rerunProcessAgenda([
                makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, agendaItemTitle: 'Διορθωμένος τίτλος' }),
                makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, agendaItemTitle: 'Θέμα 2' }),
            ])
            expect((await subject()).agendaItemTitle).toBe(officeTitle)
        })

        test('a save of the title that it has does not make the title the office\'s', async () => {
            await saveItemTitle(cityId, meetingId, userId, item1.id, 'Θέμα 1')
            expect(await subject()).toMatchObject({ agendaItemTitle: null, titleSetByOffice: false, editedById: null })
        })

        test('an item of another meeting, and an item outside the πίνακας, are refused', async () => {
            await createMeeting(cityId, { id: 'm2', administrativeBodyId: bodyId })
            await expect(saveItemTitle(cityId, 'm2', userId, item1.id, officeTitle)).rejects.toMatchObject({ code: 'subjectNotInMeeting' })
            const before = await createSubject(meetingId, cityId, { name: 'Ενημέρωση', nonAgendaReason: 'beforeAgenda' })
            await expect(saveItemTitle(cityId, meetingId, userId, before.id, officeTitle)).rejects.toMatchObject({ code: 'notARecordSubject' })
        })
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

    describe('a mayor who has no role on the council', () => {
        let mayor: { id: string }
        beforeEach(async () => {
            mayor = await createPerson(cityId, { name: 'Νίκος Νικολάου' })
            await prisma.role.create({ data: { personId: mayor.id, cityId, isHead: true } })
            await prisma.role.create({ data: { personId: mayor.id, partyId: partyAB.id } })
        })

        test.each([
            ['ABSENT', { absent: true, printedNote: 'ΑΠΩΝ' }],
            ['PRESENT', { absent: false, printedNote: null }],
        ] as const)('%s in the roll call: one row of the office, no row at an item, no vote from a pick of their party, and their line in the minutes', async (status, line) => {
            await saveAttendance(cityId, meetingId, userId, { rollCall: [...allPresent(), { personId: mayor.id, status }], changes: [] })
            await saveItemEntry(cityId, meetingId, userId, {
                subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
                picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }],
            })
            expect(await prisma.meetingAttendance.findMany({ where: { personId: mayor.id }, select: { status: true, source: true } })).toEqual([{ status, source: 'manual' }])
            expect(await prisma.subjectAttendance.count({ where: { personId: mayor.id } })).toBe(0)
            expect(await prisma.subjectAttendance.count({ where: { subjectId: item1.id } })).toBe(3)
            expect(await votesOf(item1.id)).toEqual([[a.id, 'AGAINST', 'manual'], [b.id, 'AGAINST', 'manual'], [c.id, 'FOR', 'decision']].sort())

            const minutes = await getMinutesData(cityId, meetingId)
            const absentIds = new Set((minutes.absentMembers ?? []).map(member => member.personId))
            expect(buildRollCall(minutes.councilComposition!, absentIds, minutes.administrativeBody!.type).mayor).toMatchObject({ personId: mayor.id, ...line })
        })
    })

    test('an entered item keeps its place when a later summarize reads it as withdrawn', async () => {
        await saveItemEntry(cityId, meetingId, userId, { subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'unanimous', picks: [] })
        expect((await prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })).editedById).toBeNull()
        await rerunSummarize([makeSubject({ id: item1.id, name: 'Θέμα 1', agendaItemIndex: 1, withdrawn: true }), makeSubject({ id: item2.id, name: 'Θέμα 2', agendaItemIndex: 2, withdrawn: true })])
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

    describe('an item with a linked document that the office marked withdrawn', () => {
        const save = (over: Partial<SavedItem> = {}) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'unanimous', picks: [], ...over,
        })
        const linkDocument = async () => {
            const candidate = await prisma.decisionCandidate.create({ data: {
                cityId, councilMeetingId: meetingId, ada: 'ΑΔΑ-7', title: 'Απόφαση', pdfUrl: 'https://example.com/7.pdf', decisionNumber: '12/2026', readStatus: 'ok',
            } })
            await assignCandidate(cityId, meetingId, candidate.id, item1.id, userId)
        }
        const decision = () => prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })
        const subject = () => prisma.subject.findUniqueOrThrow({ where: { id: item1.id } })

        beforeEach(async () => {
            await save()
            await linkDocument()
            await save({ withdrawn: true, decisionNumber: null })
        })

        test('stays the office\'s: the office changes it back, and the document stays linked', async () => {
            expect(await subject()).toMatchObject({ withdrawn: true, withdrawnOrNoDecisionSetByOffice: true })
            await save({ result: 'majority', picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }] })
            expect(await subject()).toMatchObject({ withdrawn: false })
            expect(await decision()).toMatchObject({ enteredByOffice: true, decisionNumber: '11/2026', voteResultPhrase: 'Κατά πλειοψηφία', ada: 'ΑΔΑ-7', pdfUrl: 'https://example.com/7.pdf' })
            expect(await votesOf(item1.id)).toContainEqual([c.id, 'AGAINST', 'manual'])
        })

        test('goes back to its document when the office takes the entry back, and the office then cannot change it', async () => {
            await clearItemEntry(cityId, meetingId, userId, item1.id)
            expect(await subject()).toMatchObject({ withdrawn: false, noDecision: false })
            expect(await decision()).toMatchObject({ enteredByOffice: false, ada: 'ΑΔΑ-7', pdfUrl: 'https://example.com/7.pdf' })
            await expect(save()).rejects.toMatchObject({ code: 'fromDocument' })
            await expect(save({ withdrawn: true })).rejects.toMatchObject({ code: 'fromDocument' })
        })
    })

    test('an item that a task marked withdrawn, with only a document, stays the document\'s (G18)', async () => {
        await prisma.decision.create({ data: { subjectId: item1.id, ada: 'ΑΔΑ-7', pdfUrl: 'https://example.com/7.pdf', decisionNumber: '12/2026' } })
        await prisma.subject.update({ where: { id: item1.id }, data: { withdrawn: true } })
        await expect(saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '99/2026', summary: null, result: 'unanimous', picks: [],
        })).rejects.toMatchObject({ code: 'fromDocument' })
    })

    describe('a document over an entered item, by the links that refuse or replace', () => {
        const link = (n: number) => ({ subjectId: item1.id, pdfUrl: `https://example.com/${n}.pdf`, ada: `ΑΔΑ-${n}`, createdById: userId })
        const decision = () => prisma.decision.findUniqueOrThrow({ where: { subjectId: item1.id } })
        const candidateOf = (n: number) => prisma.decisionCandidate.create({ data: {
            cityId, councilMeetingId: meetingId, ada: `ΑΔΑ-${n}`, title: 'Απόφαση', pdfUrl: `https://example.com/${n}.pdf`, decisionNumber: `${n}/2026`, readStatus: 'ok',
        } })

        beforeEach(() => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: '11/2026', summary: 'Κείμενο', result: 'unanimous', picks: [],
        }))

        test('an entry with no document holds none, so `refuse` lets the first document in and refuses the second', async () => {
            expect(await getHeldDecision(item1.id)).toBeNull()
            await saveDecision(cityId, meetingId, link(7), 'refuse')
            expect(await decision()).toMatchObject({ ada: 'ΑΔΑ-7', decisionNumber: '11/2026', summary: 'Κείμενο', enteredById: userId })
            await expect(saveDecision(cityId, meetingId, link(8), 'refuse')).rejects.toMatchObject({ writeCause: { code: 'subjectHasDecision' } })
        })

        test('`replace` swaps the document, keeps the entry and returns the old candidate', async () => {
            const first = await candidateOf(7)
            await assignCandidate(cityId, meetingId, first.id, item1.id, userId)
            const entered = await decision()

            await saveDecision(cityId, meetingId, link(8), 'replace')
            expect(await decision()).toMatchObject({ id: entered.id, ada: 'ΑΔΑ-8', decisionNumber: '11/2026', summary: 'Κείμενο', voteResultPhrase: entered.voteResultPhrase, enteredById: userId })
            expect((await prisma.decisionCandidate.findUniqueOrThrow({ where: { id: first.id } })).decisionId).toBeNull()

            const next = await candidateOf(9)
            await assignCandidate(cityId, meetingId, next.id, item1.id, userId, { replace: true })
            expect(await decision()).toMatchObject({ id: entered.id, ada: 'ΑΔΑ-9', decisionNumber: '11/2026', enteredById: userId })
            expect((await prisma.decisionCandidate.findUniqueOrThrow({ where: { id: next.id } })).decisionId).toBe(entered.id)
        })

        test('a document that moves to another item leaves the entry of its holder', async () => {
            await saveDecision(cityId, meetingId, link(7), 'refuse')
            const claim = await prisma.decisionCandidate.create({ data: {
                cityId, councilMeetingId: meetingId, subjectId: item2.id, ada: 'ΑΔΑ-7', title: 'Απόφαση', pdfUrl: 'https://example.com/7.pdf', decisionNumber: '7/2026', readStatus: 'ok',
            } })
            expect(await applyCandidateConflictResolution(claim.id, 'reassign')).toBe('reassigned')
            expect(await decision()).toMatchObject({
                pdfUrl: null, ada: null, title: null, createdById: null, enteredByOffice: true, decisionNumber: '11/2026', summary: 'Κείμενο', enteredById: userId,
            })
            expect(await prisma.decision.findUniqueOrThrow({ where: { subjectId: item2.id } })).toMatchObject({ ada: 'ΑΔΑ-7', enteredByOffice: false, decisionNumber: '7/2026' })
        })

        test('an unlink says that the candidate returned, and the entry stays', async () => {
            const candidate = await candidateOf(7)
            await assignCandidate(cityId, meetingId, candidate.id, item1.id, userId)
            expect(await unlinkDecision(cityId, meetingId, item1.id)).toEqual({ candidateReturned: true })
            expect(await decision()).toMatchObject({ pdfUrl: null, decisionNumber: '11/2026', enteredById: userId })
        })
    })

    describe('an entered item whose number the office left empty', () => {
        const save = (over: Partial<SavedItem> = {}) => saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: null, withdrawn: false, decisionNumber: null, summary: 'Κείμενο', result: 'unanimous', picks: [], ...over,
        })
        const decision = (subjectId = item1.id) => prisma.decision.findUniqueOrThrow({ where: { subjectId } })
        const printedNumber = async () => (await getDecisionsTableData(cityId, meetingId)).table.rows.find(row => row.subject.id === item1.id)?.decision?.number
        const candidateOf = (n: number, over: { subjectId?: string } = {}) => prisma.decisionCandidate.create({ data: {
            cityId, councilMeetingId: meetingId, ada: `ΑΔΑ-${n}`, title: 'Απόφαση', pdfUrl: `https://example.com/${n}.pdf`,
            protocolNumber: `ΠΡΩΤ-${n}`, decisionNumber: `${n}/2026`, readStatus: 'ok', ...over,
        } })
        const assign = async (n: number, options: { replace?: boolean } = {}) =>
            assignCandidate(cityId, meetingId, (await candidateOf(n)).id, item1.id, userId, options)
        const poll = async (n: number, printed: string) => {
            const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
            await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: `ΑΔΑ-${n}`, pdfUrl: `https://example.com/${n}.pdf`, protocolNumber: `ΠΡΩΤ-${n}` })],
                extractions: {
                    decisions: [makeExtractedDecision({
                        subjectId: item1.id, rollCallPresent: [a.id, b.id, c.id], decisionNumber: printed, summary: 'Άλλη περίληψη.', voteResult: 'Κατά πλειοψηφία',
                    })],
                    warnings: [],
                },
            }))
        }

        test('takes the number that its document prints, and keeps the summary and the result', async () => {
            await save()
            await poll(7, '15/2026')
            expect(await decision()).toMatchObject({ ada: 'ΑΔΑ-7', decisionNumber: '15/2026', summary: 'Κείμενο', voteResultPhrase: 'Ομόφωνα', enteredByOffice: true })
            expect(await printedNumber()).toBe('15/2026')
        })

        test('takes the number of a candidate that a person assigns, and the reading corrects it', async () => {
            await save()
            await assign(15)
            expect(await decision()).toMatchObject({ ada: 'ΑΔΑ-15', decisionNumber: '15/2026', summary: 'Κείμενο', voteResultPhrase: 'Ομόφωνα' })
            expect(await printedNumber()).toBe('15/2026')
            await poll(15, '16/2026')
            expect((await decision()).decisionNumber).toBe('16/2026')
            expect((await explainMeeting(cityId, meetingId)).issues.filter(i => i.code === 'ENTRY_DISAGREES').map(i => i.params.kind)).toEqual(['result'])
        })

        test('takes the number of a document that moves from another entered item, which loses it', async () => {
            await save()
            await save({ subjectId: item2.id })
            await assignCandidate(cityId, meetingId, (await candidateOf(15)).id, item2.id, userId)
            await prisma.decisionCandidate.deleteMany()
            const claim = await candidateOf(15, { subjectId: item1.id })
            await prisma.decisionCandidate.update({ where: { id: claim.id }, data: { decisionNumber: null } })
            expect(await applyCandidateConflictResolution(claim.id, 'reassign')).toBe('reassigned')
            expect((await decision()).decisionNumber).toBe('15/2026')
            expect(await decision(item2.id)).toMatchObject({ enteredByOffice: true, ada: null, decisionNumber: null })
        })

        test('loses the number with its document, and takes the number of the next one', async () => {
            await save()
            await assign(15)
            await assign(16, { replace: true })
            expect((await decision()).decisionNumber).toBe('16/2026')
            await deleteDecision(item1.id)
            expect(await decision()).toMatchObject({ ada: null, decisionNumber: null, summary: 'Κείμενο' })
            await assign(17)
            await saveDecision(cityId, meetingId, { subjectId: item1.id, pdfUrl: 'https://example.com/18.pdf', ada: 'ΑΔΑ-18', createdById: userId }, 'replace')
            expect((await decision()).decisionNumber).toBeNull()
        })

        test('a save that gives the filled number back leaves it the document\'s', async () => {
            await save()
            await assign(15)
            await save({ decisionNumber: '15/2026', summary: 'Νέο κείμενο' })
            expect(await decision()).toMatchObject({ decisionNumber: '15/2026', summary: 'Νέο κείμενο' })
            await poll(15, '16/2026')
            expect((await decision()).decisionNumber).toBe('16/2026')
        })

        test('the office types a number over the filled one, and it stays (G11)', async () => {
            await save()
            await assign(15)
            await save({ decisionNumber: '11/2026' })
            await poll(15, '15/2026')
            expect((await decision()).decisionNumber).toBe('11/2026')
            await deleteDecision(item1.id)
            expect((await decision()).decisionNumber).toBe('11/2026')
        })

        test('a typed number taken out, or an undo of the entry, gives the number of the document, also before a reading', async () => {
            await save({ decisionNumber: '11/2026' })
            await assign(15)
            await save()
            expect(await decision()).toMatchObject({ enteredByOffice: true, decisionNumber: '15/2026' })
            await save({ decisionNumber: '11/2026' })
            await clearItemEntry(cityId, meetingId, userId, item1.id)
            expect(await decision()).toMatchObject({ enteredByOffice: false, decisionNumber: '15/2026' })
        })

        test('a poll that reads the number and extracts nothing fills it, and the picks follow the new order of the items', async () => {
            await prisma.administrativeBody.update({ where: { id: bodyId }, data: { decisionConventions: {
                version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
                statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only',
                mayorStatedSeparately: true, decisionNumbersFollowDiscussion: true, provenance: { source: 'manual' },
            } } })
            // Βλάχος leaves at item 2, so item 1 has the vote until its number puts it after item 2.
            await saveAttendance(cityId, meetingId, userId, { rollCall: allPresent(), changes: [{ personId: b.id, kind: 'DEPARTURE', subjectId: item2.id }] })
            await save({ subjectId: item2.id, decisionNumber: '10/2026' })
            await save({ result: 'majority', picks: [{ kind: 'party', partyId: partyAB.id, vote: 'AGAINST' }] })
            expect((await votesOf(item1.id)).map(([personId]) => personId)).toContain(b.id)

            const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
            await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                matches: [makePollDecisionsMatch({ subjectId: item1.id, ada: 'ΑΔΑ-15', pdfUrl: 'https://example.com/15.pdf' })],
                decisions: [{
                    ada: 'ΑΔΑ-15', title: 'Απόφαση', pdfUrl: 'https://example.com/15.pdf', protocolNumber: null, publishDate: '2026-10-05',
                    meetingDate: '2026-10-01', decisionNumber: '15/2026', readStatus: 'ok', subjectId: item1.id, confidence: 0.9, reasoning: null, fromKnown: false,
                }],
            }))
            expect((await decision()).decisionNumber).toBe('15/2026')
            expect((await votesOf(item1.id)).map(([personId]) => personId)).not.toContain(b.id)
        })

        describe('when a poll brings a reading of a document', () => {
            const pollReading = async (subjectId: string, matches: ReturnType<typeof makePollDecisionsMatch>[] = []) => {
                const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
                await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                    matches,
                    extractions: {
                        decisions: [makeExtractedDecision({
                            subjectId, excerpt: 'ΑΠΟΦΑΣΙΖΕΙ', references: 'Ν. 3852/2010', rollCallPresent: [a.id, b.id, c.id], decisionNumber: '15/2026',
                            summary: 'Άλλη περίληψη.', voteResult: 'Κατά πλειοψηφία', subjectInfo: { number: 1, isOutOfAgenda: false }, mayorPresent: true,
                            diavgeiaTitle: 'Απόφαση', diavgeiaProtocolNumber: 'ΠΡΩΤ-15', diavgeiaPublishDate: '2026-10-05',
                        })],
                        warnings: [],
                    },
                }))
            }
            const expectOnlyTheEntry = async (subjectId: string) => {
                expect(await decision(subjectId)).toMatchObject({
                    enteredByOffice: true, summary: 'Κείμενο', voteResultPhrase: 'Ομόφωνα', decisionNumber: null,
                    pdfUrl: null, ada: null, title: null, protocolNumber: null, publishDate: null, meetingDate: null,
                    excerpt: null, references: null, extraction: null, extractorVersion: null, declaredItemNumber: null, declaredOutOfAgenda: null, mayorPresent: null,
                })
                const row = (await getDecisionsTableData(cityId, meetingId)).table.rows.find(r => r.subject.id === subjectId)
                expect(row?.decision).toMatchObject({ number: null })
                await clearItemEntry(cityId, meetingId, userId, subjectId)
                expect(await prisma.decision.findUnique({ where: { subjectId } })).toBeNull()
            }

            test('the document of another item, whose match the poll refuses, leaves nothing on the entry', async () => {
                await prisma.decision.create({ data: { subjectId: item1.id, ada: 'ΑΔΑ-15', pdfUrl: 'https://example.com/15.pdf', decisionNumber: '15/2026' } })
                await save({ subjectId: item2.id })
                await pollReading(item2.id, [makePollDecisionsMatch({ subjectId: item2.id, ada: 'ΑΔΑ-15', pdfUrl: 'https://example.com/15.pdf' })])
                expect(await decision()).toMatchObject({ ada: 'ΑΔΑ-15', decisionNumber: '15/2026' })
                expect(await prisma.decisionCandidate.findFirstOrThrow({ where: { ada: 'ΑΔΑ-15' } })).toMatchObject({ subjectId: item2.id, decisionId: null })
                await expectOnlyTheEntry(item2.id)
            })

            test('a document that was removed before its reading arrived leaves nothing on the entry', async () => {
                await save()
                await assign(15)
                await deleteDecision(item1.id)
                await pollReading(item1.id)
                await expectOnlyTheEntry(item1.id)
            })

            test('an unlink after the reading erases the reading and keeps the entry', async () => {
                await save()
                await assign(15)
                await pollReading(item1.id)
                expect(await decision()).toMatchObject({ ada: 'ΑΔΑ-15', excerpt: 'ΑΠΟΦΑΣΙΖΕΙ', extraction: expect.objectContaining({ decisionNumber: '15/2026' }) })
                expect(await unlinkDecision(cityId, meetingId, item1.id)).toEqual({ candidateReturned: true })
                await expectOnlyTheEntry(item1.id)
            })

            test('the first page of the linked document does not replace a number that the office typed', async () => {
                await save({ decisionNumber: '11/2026' })
                await assign(15)
                const task = await createTaskStatus(meetingId, cityId, { type: 'pollDecisions', version: 4 })
                await handlePollDecisionsResult(task.id, makePollDecisionsResult({
                    decisions: [{
                        ada: 'ΑΔΑ-15', title: 'Απόφαση', pdfUrl: 'https://example.com/15.pdf', protocolNumber: null, publishDate: '2026-10-05', meetingDate: '2026-10-01',
                        decisionNumber: '15/2026', readStatus: 'ok', fromKnown: false, subjectId: null, confidence: null, reasoning: null,
                    }],
                }))
                expect(await decision()).toMatchObject({ ada: 'ΑΔΑ-15', decisionNumber: '11/2026', decisionNumberSetByOffice: true })
            })

            test('a linked PDF with no ΑΔΑ is read', async () => {
                await save()
                await saveDecision(cityId, meetingId, { subjectId: item1.id, pdfUrl: 'https://example.com/upload.pdf', createdById: userId }, 'refuse')
                await pollReading(item1.id)
                expect(await decision()).toMatchObject({ ada: null, decisionNumber: '15/2026', excerpt: 'ΑΠΟΦΑΣΙΖΕΙ', extraction: expect.objectContaining({ decisionNumber: '15/2026' }) })
            })
        })
    })

    test('the subjects of a page name no voter to a reader, and hold no user id for anyone', async () => {
        await saveItemEntry(cityId, meetingId, userId, {
            subjectId: item1.id, title: 'Ο τίτλος του γραφείου', withdrawn: false, decisionNumber: '11/2026', summary: null, result: 'majority',
            picks: [{ kind: 'person', personId: c.id, vote: 'AGAINST' }],
        })
        const forEditor = await getSubjectsForMeeting(cityId, meetingId)
        const forReader = forEditor.map(subject => recordForViewer(subject, false))

        expect(JSON.stringify(forEditor)).toContain('Γιώργος Γεωργίου')
        expect(JSON.stringify(forEditor)).not.toContain(userId)
        const entered = forReader.find(subject => subject.id === item1.id)!
        expect(entered.votes.map(v => v.voteType).sort()).toEqual(['AGAINST', 'FOR', 'FOR'])
        for (const person of [a, b, c]) expect(JSON.stringify(entered)).not.toContain(person.id)
    })
})
