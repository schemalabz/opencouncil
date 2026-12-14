/** @jest-environment node */
import prisma from '@/lib/db/prisma'
import { getMeetingDurationsMs } from '@/lib/db/utils/meetingDuration'
import { getReportMeetings } from '@/lib/db/reportMeetings'
import { GET as volumeChart } from '@/app/api/admin/reviews/volume-chart/route'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import {
    createCity,
    createMeeting,
    createSpeakerSegment,
    createSpeakerTag,
    createTaskStatus,
    createUtterance,
    signInAsSuperAdmin,
} from '../helpers/factories'

/**
 * The duration of a meeting comes from one aggregate in the database. The
 * reviews volume chart and the progress report both read it, and neither
 * loads the utterances.
 */
describe('meeting durations', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    /** A meeting whose utterances are the given [start, end] pairs in seconds, one segment each. */
    async function seedMeeting(cityId: string, id: string, utterances: Array<[number, number]>, dateTime = new Date()) {
        await createMeeting(cityId, { id, dateTime })
        const tag = await createSpeakerTag()
        for (const [startTimestamp, endTimestamp] of utterances) {
            const segment = await createSpeakerSegment(id, cityId, { speakerTagId: tag.id, startTimestamp, endTimestamp })
            await createUtterance(segment.id, { startTimestamp, endTimestamp })
        }
    }

    describe('getMeetingDurationsMs', () => {
        it('measures each meeting from its first utterance to its last one', async () => {
            await createCity({ id: 'city1' })
            await createCity({ id: 'city2' })
            await seedMeeting('city1', 'm1', [[10, 20], [300, 3610]])
            // The same meeting id in another city must not mix in.
            await seedMeeting('city2', 'm1', [[0, 50]])

            const durationOf = await getMeetingDurationsMs([{ cityId: 'city1', id: 'm1' }, { cityId: 'city2', id: 'm1' }])

            expect(durationOf({ cityId: 'city1', id: 'm1' })).toBe(3_600_000)
            expect(durationOf({ cityId: 'city2', id: 'm1' })).toBe(50_000)
        })

        it('gives 0 for segments without utterances and null without segments', async () => {
            await createCity({ id: 'city1' })
            await createMeeting('city1', { id: 'no-segments' })
            await createMeeting('city1', { id: 'no-utterances' })
            const tag = await createSpeakerTag()
            await createSpeakerSegment('no-utterances', 'city1', { speakerTagId: tag.id })

            const durationOf = await getMeetingDurationsMs([
                { cityId: 'city1', id: 'no-segments' },
                { cityId: 'city1', id: 'no-utterances' },
            ])

            expect(durationOf({ cityId: 'city1', id: 'no-segments' })).toBeNull()
            expect(durationOf({ cityId: 'city1', id: 'no-utterances' })).toBe(0)
        })

        it('counts an utterance whose end is before its start on both bounds', async () => {
            await createCity({ id: 'city1' })
            // The first one starts last and ends first: its end is the earliest timestamp.
            await seedMeeting('city1', 'm1', [[900, 5], [100, 200]])

            const durationOf = await getMeetingDurationsMs([{ cityId: 'city1', id: 'm1' }])

            expect(durationOf({ cityId: 'city1', id: 'm1' })).toBe(895_000)
        })

        it('gives null for every meeting when the list is empty', async () => {
            const durationOf = await getMeetingDurationsMs([])
            expect(durationOf({ cityId: 'city1', id: 'm1' })).toBeNull()
        })
    })

    it('gives the progress report the duration of each meeting, and null for one with no transcript', async () => {
        const city = await createCity({ id: 'city1' })
        await seedMeeting('city1', 'transcribed', [[5, 65], [100, 1805]], new Date('2026-03-10T16:00:00Z'))
        await createMeeting('city1', { id: 'empty', dateTime: new Date('2026-03-11T16:00:00Z') })

        const report = await getReportMeetings(city, '2026-03-01', '2026-03-31')

        expect(report.map(m => [m.id, m.durationMs])).toEqual([
            ['transcribed', 1_800_000],
            ['empty', null],
        ])
    })

    it('sums the volume chart per week from the durations, split by review state', async () => {
        await signInAsSuperAdmin()
        await createCity({ id: 'customer', status: 'supported' })
        await createCity({ id: 'demo' })
        const now = new Date()

        await seedMeeting('customer', 'reviewed', [[0, 3600]], now)
        await createTaskStatus('reviewed', 'customer', { type: 'transcribe', status: 'succeeded' })
        await createTaskStatus('reviewed', 'customer', { type: 'humanReview', status: 'succeeded' })

        await seedMeeting('customer', 'waiting-1', [[0, 600]], now)
        await createTaskStatus('waiting-1', 'customer', { type: 'transcribe', status: 'succeeded' })
        await seedMeeting('customer', 'waiting-2', [[100, 1300]], now)
        await createTaskStatus('waiting-2', 'customer', { type: 'transcribe', status: 'succeeded' })

        // Not transcribed, and not a customer city: neither counts.
        await seedMeeting('customer', 'no-task', [[0, 999]], now)
        await seedMeeting('demo', 'other-city', [[0, 999]], now)
        await createTaskStatus('other-city', 'demo', { type: 'transcribe', status: 'succeeded' })

        const response = await volumeChart()
        const weeks: Array<{ week: string; reviewed: number; needsReview: number }> = await response.json()

        expect(response.status).toBe(200)
        expect(weeks).toHaveLength(12)
        // One week holds every meeting. The test does not name the week: the route
        // reads the clock again, and Monday 00:00 can fall between the two reads.
        expect(weeks.filter(w => w.reviewed !== 0 || w.needsReview !== 0)).toEqual([
            { week: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), reviewed: 3_600_000, needsReview: 1_800_000 },
        ])
    })
})
