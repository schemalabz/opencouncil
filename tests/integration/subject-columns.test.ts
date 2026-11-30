/** @jest-environment node */
import { NextRequest } from 'next/server'
import prisma from '@/lib/db/prisma'
import { GET as listMeetings } from '@/app/api/cities/[cityId]/meetings/route'
import { getSubjectsForMeeting } from '@/lib/db/subject'
import { saveItemEntry } from '@/lib/db/meetingEntry'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createCity, createMeeting, createSubject, createUser } from '../helpers/factories'

jest.mock('next/cache', () => ({ unstable_cache: <T>(fn: T) => fn, revalidateTag: jest.fn(), revalidatePath: jest.fn() }))
jest.mock('@/lib/realm.server', () => ({ getRealm: async () => 'greece' }))

/** Every read that includes a whole Subject gives a page or an API answer the same columns. */
describe('the columns of a subject', () => {
    beforeAll(() => ensureTestDb())
    beforeEach(() => resetDatabase(prisma))

    test('the list of meetings has the columns of the meeting page', async () => {
        await createCity({ id: 'zografou' })
        await createMeeting('zografou', { id: 'm1', released: true })
        const subject = await createSubject('m1', 'zografou', { name: 'Θέμα 1', agendaItemIndex: 1 })
        const { id: userId } = await createUser('office@example.org')
        await saveItemEntry('zografou', 'm1', userId, {
            subjectId: subject.id, title: 'Ο τίτλος του γραφείου', withdrawn: false, decisionNumber: null, summary: null, result: 'unanimous', picks: [],
        })

        const response = await listMeetings(new NextRequest('http://localhost/api/cities/zografou/meetings'), { params: Promise.resolve({ cityId: 'zografou' }) })
        const body = await response.text()
        const [listed] = (JSON.parse(body) as { subjects: object[] }[])[0].subjects
        const [onPage] = await getSubjectsForMeeting('zografou', 'm1')
        const columns = Object.keys(prisma.subject.fields)

        expect(Object.keys(listed).filter(key => columns.includes(key)).sort()).toEqual(Object.keys(onPage).filter(key => columns.includes(key)).sort())
        expect(body).not.toContain(userId)
    })
})
