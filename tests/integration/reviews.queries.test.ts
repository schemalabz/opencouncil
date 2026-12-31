/** @jest-environment node */
import prisma from '@/lib/db/prisma'
import { getReviewStats, getMeetingsNeedingReview, getReviewers, getReviewProgressForMeeting } from '@/lib/db/reviews'
import { getMeetingUploadLists } from '@/lib/db/meetings'
import { deadlineState, sortReviews } from '@/lib/reviews/sortReviews'
import { setMeetingReviewer } from '@/lib/db/meetingReviewers'
import { __setSessionEmail } from '../mocks/auth'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import {
    createAdministrativeBody,
    createCity,
    createGrant,
    createMeeting,
    createSpeakerSegment,
    createSpeakerTag,
    createTaskStatus,
    createUser,
    createUtterance,
    createUtteranceEdit,
    signInAsSuperAdmin,
} from '../helpers/factories'

/**
 * Characterization tests for the admin review queries (issues #560, #303).
 * They pin the query semantics so the candidate-first rewrite cannot
 * change behavior. Correctness only — the scale problem needs prod-size
 * data and is verified separately with EXPLAIN.
 */
describe('review queries', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        await signInAsSuperAdmin()
    })

    /** A supported-city meeting with one utterance; returns ids for edits. */
    async function seedMeeting(params: {
        cityId: string
        meetingId: string
        transcribe?: boolean
        humanReview?: boolean
        humanReviewCreatedAt?: Date
        dateTime?: Date
        administrativeBodyId?: string
    }) {
        await createMeeting(params.cityId, {
            id: params.meetingId,
            dateTime: params.dateTime ?? new Date(Date.now() - 24 * 60 * 60 * 1000),
            administrativeBodyId: params.administrativeBodyId,
        })
        if (params.transcribe !== false) {
            await createTaskStatus(params.meetingId, params.cityId, {
                type: 'transcribe', status: 'succeeded',
            })
        }
        if (params.humanReview) {
            await createTaskStatus(params.meetingId, params.cityId, {
                type: 'humanReview', status: 'succeeded',
                createdAt: params.humanReviewCreatedAt,
            })
        }
        const tag = await createSpeakerTag()
        const segment = await createSpeakerSegment(params.meetingId, params.cityId, {
            speakerTagId: tag.id,
        })
        const utterance = await createUtterance(segment.id)
        return { utterance }
    }

    describe('getReviewStats', () => {
        it('splits needs-review and in-progress by presence of user edits', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const editor = await createUser('editor@example.com')

            // No user edits -> needsReview
            await seedMeeting({ cityId: 'city1', meetingId: 'm-untouched' })
            // Task edits only -> still needsReview
            const taskOnly = await seedMeeting({ cityId: 'city1', meetingId: 'm-task-only' })
            await createUtteranceEdit(taskOnly.utterance.id, { editedBy: 'task' })
            // User edit -> inProgress
            const started = await seedMeeting({ cityId: 'city1', meetingId: 'm-started' })
            await createUtteranceEdit(started.utterance.id, { editedBy: 'user', userId: editor.id })

            const stats = await getReviewStats()
            expect(stats.needsReview).toBe(2)
            expect(stats.inProgress).toBe(1)
        })

        it('excludes completed, untranscribed, and unsupported-city meetings', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            await createCity({ id: 'city2', name: 'Other', status: 'demo' })

            // humanReview succeeded -> out of both counts, into completed
            await seedMeeting({ cityId: 'city1', meetingId: 'm-done', humanReview: true })
            // no transcribe -> ignored
            await seedMeeting({ cityId: 'city1', meetingId: 'm-raw', transcribe: false })
            // unsupported city -> ignored
            await seedMeeting({ cityId: 'city2', meetingId: 'm-elsewhere' })

            const stats = await getReviewStats()
            expect(stats.needsReview).toBe(0)
            expect(stats.inProgress).toBe(0)
            expect(stats.completedToday).toBe(1)
            expect(stats.completedThisWeek).toBe(1)
        })

        // The widget links to the list, so both count the same meetings (#829).
        // A body whose pipeline runs unattended has no review step: its
        // meetings are in neither, whatever its tier. The rule reads the type,
        // so a council set to the secondary tier stays in the queue.
        it('counts the meetings that the list shows, with youth councils present', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const youth = await createAdministrativeBody('city1', { type: 'youthCouncil', name: 'Συμβούλιο Νέων' })
            const promoted = await createAdministrativeBody('city1', { type: 'youthCouncil', tier: 'primary', name: 'Συμβούλιο Νέων Β' })
            const company = await createAdministrativeBody('city1', { type: 'council', tier: 'secondary', name: 'Εταιρεία' })
            const editor = await createUser('editor@example.com')

            await seedMeeting({ cityId: 'city1', meetingId: 'm-no-body' })
            const started = await seedMeeting({ cityId: 'city1', meetingId: 'm-company', administrativeBodyId: company.id })
            await createUtteranceEdit(started.utterance.id, { editedBy: 'user', userId: editor.id })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-youth', administrativeBodyId: youth.id })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-promoted', administrativeBodyId: promoted.id })

            const stats = await getReviewStats()
            const list = await getMeetingsNeedingReview({ show: 'needsAttention', last30Days: false })
            expect(list.map(m => m.meetingId).sort()).toEqual(['m-company', 'm-no-body'])
            expect(stats.needsReview + stats.inProgress).toBe(list.length)
            expect(stats).toMatchObject({ needsReview: 1, inProgress: 1 })
        })

        it('leaves the meetings of a body whose pipeline runs unattended off the upload dashboard', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const youth = await createAdministrativeBody('city1', { type: 'youthCouncil', name: 'Συμβούλιο Νέων' })
            const company = await createAdministrativeBody('city1', { type: 'council', tier: 'secondary', name: 'Εταιρεία' })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-no-body', transcribe: false })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-company', transcribe: false, administrativeBodyId: company.id })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-youth', transcribe: false, administrativeBodyId: youth.id })
            const future = new Date(Date.now() + 24 * 60 * 60 * 1000)
            await seedMeeting({ cityId: 'city1', meetingId: 'm-youth-next', transcribe: false, administrativeBodyId: youth.id, dateTime: future })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-next', transcribe: false, dateTime: future })

            const { needsUpload, scheduled } = await getMeetingUploadLists(false, null)
            expect(needsUpload.map(m => m.id).sort()).toEqual(['m-company', 'm-no-body'])
            expect(scheduled.map(m => m.id)).toEqual(['m-next'])
        })

        it('counts completions inside the current week only', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
            await seedMeeting({
                cityId: 'city1', meetingId: 'm-old-done',
                humanReview: true, humanReviewCreatedAt: eightDaysAgo,
            })

            const stats = await getReviewStats()
            expect(stats.completedToday).toBe(0)
            expect(stats.completedThisWeek).toBe(0)
        })
    })

    describe('getMeetingsNeedingReview', () => {
        it('returns aggregate stats per meeting', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const editor = await createUser('editor@example.com')
            const seeded = await seedMeeting({ cityId: 'city1', meetingId: 'm1' })
            await createUtteranceEdit(seeded.utterance.id, { editedBy: 'user', userId: editor.id })

            const items = await getMeetingsNeedingReview({ show: 'all' })
            expect(items).toHaveLength(1)
            expect(items[0].meetingId).toBe('m1')
            expect(items[0].totalUtterances).toBe(1)
            expect(items[0].userEditedUtterances).toBe(1)
            expect(items[0].primaryReviewer?.userId).toBe(editor.id)
        })

        it('gives the time after the last edited utterance as left to review', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const editor = await createUser('editor@example.com')
            // One utterance of 0-10 s is there from the seed; this adds 10-40 s and 40-100 s.
            async function seedLong(meetingId: string, humanReview = false) {
                const { utterance } = await seedMeeting({ cityId: 'city1', meetingId, humanReview })
                const middle = await createUtterance(utterance.speakerSegmentId, { startTimestamp: 10, endTimestamp: 40 })
                await createUtterance(utterance.speakerSegmentId, { startTimestamp: 40, endTimestamp: 100 })
                return middle
            }
            await seedLong('m-untouched')
            const started = await seedLong('m-started')
            await createUtteranceEdit(started.id, { editedBy: 'user', userId: editor.id })
            const automated = await seedLong('m-task-only')
            await createUtteranceEdit(automated.id, { editedBy: 'task' })
            await seedLong('m-done', true)

            const items = await getMeetingsNeedingReview({ show: 'all' })
            expect(Object.fromEntries(items.map(i => [i.meetingId, i.leftToReviewMs]))).toEqual({
                'm-untouched': 100_000,
                'm-started': 60_000,
                'm-task-only': 100_000,
                'm-done': 0,
            })
        })

        it('filters by primary reviewer, not by any contributor', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const primary = await createUser('primary@example.com')
            const helper = await createUser('helper@example.com')

            await createMeeting('city1', { id: 'm1', dateTime: new Date(Date.now() - 24 * 60 * 60 * 1000) })
            await createTaskStatus('m1', 'city1', { type: 'transcribe', status: 'succeeded' })
            const tag = await createSpeakerTag()
            const segment = await createSpeakerSegment('m1', 'city1', { speakerTagId: tag.id })
            const u1 = await createUtterance(segment.id)
            const u2 = await createUtterance(segment.id, { startTimestamp: 10, endTimestamp: 20 })
            const u3 = await createUtterance(segment.id, { startTimestamp: 20, endTimestamp: 30 })
            // primary: 2 edits, helper: 1 edit
            await createUtteranceEdit(u1.id, { editedBy: 'user', userId: primary.id })
            await createUtteranceEdit(u2.id, { editedBy: 'user', userId: primary.id })
            await createUtteranceEdit(u3.id, { editedBy: 'user', userId: helper.id })

            const forPrimary = await getMeetingsNeedingReview({ show: 'all', reviewerId: primary.id })
            expect(forPrimary).toHaveLength(1)

            const forHelper = await getMeetingsNeedingReview({ show: 'all', reviewerId: helper.id })
            expect(forHelper).toHaveLength(0)
        })

        it('shows an assigned superadmin who has no edits, and filters by them', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const owner = await createUser('owner@example.com', { isSuperAdmin: true })
            await seedMeeting({ cityId: 'city1', meetingId: 'm1' })
            await seedMeeting({ cityId: 'city1', meetingId: 'm2' })
            await setMeetingReviewer({ cityId: 'city1', meetingId: 'm1' }, owner.id)

            const all = await getMeetingsNeedingReview({ show: 'all' })
            const m1 = all.find(i => i.meetingId === 'm1')
            expect(m1?.status).toBe('needsReview')
            expect(m1?.assignedReviewer?.id).toBe(owner.id)
            expect(all.find(i => i.meetingId === 'm2')?.assignedReviewer).toBeNull()

            const forOwner = await getMeetingsNeedingReview({ show: 'all', reviewerId: owner.id })
            expect(forOwner.map(i => i.meetingId)).toEqual(['m1'])

            const machine = await createUser('machine@example.com', { isSuperAdmin: true, isMachine: true })
            const reviewers = await getReviewers()
            expect(reviewers.map(r => r.id)).toContain(owner.id)
            expect(reviewers.map(r => r.id)).not.toContain(machine.id)
        })

        // For a superadmin the realms are null already, so only a realm admin
        // shows that each query reads the realms of the viewer.
        it('shows a realm admin the meetings, the counts and the reviewers of their realm only', async () => {
            await createCity({ id: 'athens', status: 'supported', realm: 'greece' })
            await createCity({ id: 'nicosia', status: 'supported', realm: 'cyprus' })
            const greekEditor = await createUser('greek-editor@example.com')
            const cypriotEditor = await createUser('cypriot-editor@example.com')
            const greek = await seedMeeting({ cityId: 'athens', meetingId: 'm-athens' })
            await createUtteranceEdit(greek.utterance.id, { editedBy: 'user', userId: greekEditor.id })
            const cypriot = await seedMeeting({ cityId: 'nicosia', meetingId: 'm-nicosia' })
            await createUtteranceEdit(cypriot.utterance.id, { editedBy: 'user', userId: cypriotEditor.id })
            const realmAdmin = await createUser('realm-admin@integration.test')
            await createGrant(realmAdmin.id, { realm: 'cyprus' })
            __setSessionEmail(realmAdmin.email)

            const items = await getMeetingsNeedingReview({ show: 'all' })
            expect(items.map(i => i.meetingId)).toEqual(['m-nicosia'])
            expect(await getReviewStats()).toMatchObject({ needsReview: 0, inProgress: 1 })
            expect((await getReviewers()).map(r => r.id)).toEqual([cypriotEditor.id])
        })

        it('leaves the assignment out of the meeting detail, which city admins can read', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const owner = await createUser('owner@example.com', { isSuperAdmin: true })
            await seedMeeting({ cityId: 'city1', meetingId: 'm1' })
            await setMeetingReviewer({ cityId: 'city1', meetingId: 'm1' }, owner.id)

            const detail = await getReviewProgressForMeeting({ cityId: 'city1', meetingId: 'm1' })
            expect(detail).not.toBeNull()
            expect(detail).not.toHaveProperty('assignedReviewer')
            expect(JSON.stringify(detail)).not.toContain(owner.email)
        })

        it('filters by the assigned reviewer instead of the primary reviewer', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const owner = await createUser('owner@example.com', { isSuperAdmin: true })
            const editor = await createUser('editor@example.com')
            const seeded = await seedMeeting({ cityId: 'city1', meetingId: 'm1' })
            await createUtteranceEdit(seeded.utterance.id, { editedBy: 'user', userId: editor.id })

            expect(await getMeetingsNeedingReview({ show: 'all', reviewerId: editor.id })).toHaveLength(1)

            await setMeetingReviewer({ cityId: 'city1', meetingId: 'm1' }, owner.id)

            const [item] = await getMeetingsNeedingReview({ show: 'all', reviewerId: owner.id })
            expect(item.primaryReviewer?.userId).toBe(editor.id)
            expect(await getMeetingsNeedingReview({ show: 'all', reviewerId: editor.id })).toHaveLength(0)
        })

        describe('time since transcription', () => {
            const HOUR = 60 * 60 * 1000

            it('counts from the latest transcribe until now for an unreviewed meeting', async () => {
                await createCity({ id: 'city1', status: 'supported' })
                await seedMeeting({ cityId: 'city1', meetingId: 'm1', transcribe: false })
                await createTaskStatus('m1', 'city1', {
                    type: 'transcribe', status: 'succeeded', updatedAt: new Date(Date.now() - 80 * HOUR),
                })
                const retranscribedAt = new Date(Date.now() - 30 * HOUR)
                await createTaskStatus('m1', 'city1', {
                    type: 'transcribe', status: 'succeeded', updatedAt: retranscribedAt,
                })
                // A failed run does not restart the clock.
                await createTaskStatus('m1', 'city1', {
                    type: 'transcribe', status: 'failed', updatedAt: new Date(Date.now() - HOUR),
                })

                const [item] = await getMeetingsNeedingReview({ show: 'all' })
                expect(item.transcribedAt).toEqual(retranscribedAt)
                expect(item.reviewWaitMs).toBeGreaterThanOrEqual(30 * HOUR)
                expect(item.reviewWaitMs).toBeLessThan(31 * HOUR)
            })

            it('stops at humanReview for a completed meeting', async () => {
                await createCity({ id: 'city1', status: 'supported' })
                await seedMeeting({ cityId: 'city1', meetingId: 'm1', transcribe: false })
                const now = Date.now()
                await createTaskStatus('m1', 'city1', {
                    type: 'transcribe', status: 'succeeded', updatedAt: new Date(now - 50 * HOUR),
                })
                await createTaskStatus('m1', 'city1', {
                    type: 'humanReview', status: 'succeeded', updatedAt: new Date(now - 20 * HOUR),
                })

                const [item] = await getMeetingsNeedingReview({ show: 'all' })
                expect(item.status).toBe('completed')
                expect(item.reviewWaitMs).toBe(30 * HOUR)
                expect(item.reviewedAt).toEqual(new Date(now - 20 * HOUR))
            })

            it('counts until now when the review came before a re-transcription', async () => {
                await createCity({ id: 'city1', status: 'supported' })
                await seedMeeting({ cityId: 'city1', meetingId: 'm1', transcribe: false })
                const now = Date.now()
                await createTaskStatus('m1', 'city1', {
                    type: 'transcribe', status: 'succeeded', updatedAt: new Date(now - 100 * HOUR),
                })
                // This review belongs to the first transcript.
                await createTaskStatus('m1', 'city1', {
                    type: 'humanReview', status: 'succeeded', updatedAt: new Date(now - 90 * HOUR),
                })
                await createTaskStatus('m1', 'city1', {
                    type: 'transcribe', status: 'succeeded', updatedAt: new Date(now - 24 * HOUR),
                })

                const [item] = await getMeetingsNeedingReview({ show: 'all' })
                // The status stays completed, but the clock of the new transcript runs.
                expect(item.status).toBe('completed')
                expect(item.reviewedAt).toBeNull()
                expect(item.reviewWaitMs).toBeGreaterThanOrEqual(24 * HOUR)
                expect(item.reviewWaitMs).toBeLessThan(25 * HOUR)
            })
        })

        describe('review deadline', () => {
            const HOUR = 60 * 60 * 1000

            /** A meeting whose latest transcribe finished `hoursAgo` hours ago. */
            async function transcribed(cityId: string, meetingId: string, hoursAgo: number, reviewedHoursAgo?: number) {
                const now = Date.now()
                await seedMeeting({ cityId, meetingId, transcribe: false })
                await createTaskStatus(meetingId, cityId, {
                    type: 'transcribe', status: 'succeeded', updatedAt: new Date(now - hoursAgo * HOUR),
                })
                if (reviewedHoursAgo !== undefined) {
                    await createTaskStatus(meetingId, cityId, {
                        type: 'humanReview', status: 'succeeded', updatedAt: new Date(now - reviewedHoursAgo * HOUR),
                    })
                }
            }

            function byId(items: Awaited<ReturnType<typeof getMeetingsNeedingReview>>, meetingId: string) {
                const item = items.find(i => i.meetingId === meetingId)
                if (!item) throw new Error(`no ${meetingId}`)
                return item
            }

            it('counts the time left from 48 hours after the latest transcription', async () => {
                await createCity({ id: 'c1', status: 'supported' })
                await transcribed('c1', 'm-due-soon', 40)
                await transcribed('c1', 'm-overdue', 60)
                await transcribed('c1', 'm-fresh', 1)

                const items = await getMeetingsNeedingReview({ show: 'all' })
                const expectLeft = (meetingId: string, leftHours: number) => {
                    const left = byId(items, meetingId).deadlineLeftMs
                    // The clock moves between the seed and the read.
                    expect(left).toBeLessThanOrEqual(leftHours * HOUR)
                    expect(left).toBeGreaterThan(leftHours * HOUR - 5 * 60 * 1000)
                }
                expectLeft('m-due-soon', 8)
                expectLeft('m-overdue', -12)
                expectLeft('m-fresh', 47)

                const states = Object.fromEntries(items.map(i => [i.meetingId, deadlineState(i)]))
                expect(states).toEqual({ 'm-due-soon': 'dueSoon', 'm-overdue': 'overdue', 'm-fresh': null })
                expect(sortReviews(items, 'longestWait').map(i => i.meetingId))
                    .toEqual(['m-overdue', 'm-due-soon', 'm-fresh'])
            })

            it('gives the margin at the moment of the review for a completed review', async () => {
                await createCity({ id: 'c1', status: 'supported' })
                await transcribed('c1', 'm-late', 80, 20)
                await transcribed('c1', 'm-on-time', 50, 20)

                const items = await getMeetingsNeedingReview({ show: 'all' })
                expect(byId(items, 'm-late').deadlineLeftMs).toBe(-12 * HOUR)
                expect(byId(items, 'm-on-time').deadlineLeftMs).toBe(18 * HOUR)
                expect(items.map(deadlineState)).toEqual([null, null])
            })
        })

        it('honors the show filter transitions', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-open' })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-done', humanReview: true })

            const needsAttention = await getMeetingsNeedingReview({ show: 'needsAttention' })
            expect(needsAttention.map(i => i.meetingId)).toEqual(['m-open'])

            const completed = await getMeetingsNeedingReview({ show: 'completed' })
            expect(completed.map(i => i.meetingId)).toEqual(['m-done'])

            const all = await getMeetingsNeedingReview({ show: 'all' })
            expect(all.map(i => i.meetingId).sort()).toEqual(['m-done', 'm-open'])
        })

        it('bounds results to the last 30 days when asked', async () => {
            await createCity({ id: 'city1', status: 'supported' })
            const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
            await seedMeeting({ cityId: 'city1', meetingId: 'm-recent' })
            await seedMeeting({ cityId: 'city1', meetingId: 'm-old', dateTime: fortyDaysAgo })

            const recent = await getMeetingsNeedingReview({ show: 'all', last30Days: true })
            expect(recent.map(i => i.meetingId)).toEqual(['m-recent'])

            const all = await getMeetingsNeedingReview({ show: 'all', last30Days: false })
            expect(all.map(i => i.meetingId).sort()).toEqual(['m-old', 'm-recent'])
        })
    })
})
