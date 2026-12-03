/** @jest-environment node */
import prisma from '@/lib/db/prisma'
import { ensureRegionFixture, REGION_FIXTURE_CITY_ID } from '@/lib/db/regionFixture'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'

const cityId = REGION_FIXTURE_CITY_ID

async function counts() {
    return {
        cities: await prisma.city.count({ where: { id: cityId } }),
        bodies: await prisma.administrativeBody.count({ where: { cityId } }),
        people: await prisma.person.count({ where: { cityId } }),
        roles: await prisma.role.count({ where: { person: { cityId } } }),
        meetings: await prisma.councilMeeting.count({ where: { cityId } }),
        subjects: await prisma.subject.count({ where: { cityId } }),
        utterances: await prisma.utterance.count({ where: { speakerSegment: { cityId } } }),
        contributions: await prisma.speakerContribution.count({ where: { subject: { cityId } } }),
        locations: await prisma.location.count({ where: { subjects: { some: { cityId } } } }),
    }
}

describe('ensureRegionFixture (#993)', () => {
    beforeAll(async () => {
        await ensureTestDb()
        await resetDatabase(prisma)
        await ensureRegionFixture(prisma)
    })

    test('adds a pending region with a released meeting, and a second run changes nothing', async () => {
        const first = await counts()
        expect(first).toMatchObject({ cities: 1, bodies: 3, people: 5, meetings: 2, subjects: 2, locations: 2, contributions: 3 })
        expect(first.utterances).toBeGreaterThan(0)
        await ensureRegionFixture(prisma)
        expect(await counts()).toEqual(first)

        const city = await prisma.city.findUniqueOrThrow({ where: { id: cityId } })
        expect(city).toMatchObject({ authorityType: 'region', status: 'pending', realm: 'greece' })
        expect(await prisma.councilMeeting.count({ where: { cityId, released: true } })).toBe(2)
    })

    test('has only the body types that a region has', async () => {
        const types = await prisma.administrativeBody.findMany({ where: { cityId }, select: { type: true }, orderBy: { id: 'asc' } })
        expect(types.map(body => body.type).sort()).toEqual(['committee', 'committee', 'council'])
    })

    // The title of the head must come from the catalog, and the deputy keeps a stored name.
    test('stores no role name for the head, and a role name for the deputy', async () => {
        const cityRoles = await prisma.role.findMany({ where: { cityId }, select: { isHead: true, name: true }, orderBy: { isHead: 'desc' } })
        expect(cityRoles).toEqual([
            { isHead: true, name: null },
            { isHead: false, name: 'Αντιπεριφερειάρχης Αγροτικής Ανάπτυξης' },
        ])
    })

    // The subject page shows a regional title next to each statement.
    test('gives each subject statements by people with a regional role', async () => {
        const subjects = await prisma.subject.findMany({
            where: { cityId },
            select: { id: true, contributions: { select: { speakerId: true }, orderBy: { order: 'asc' } } },
            orderBy: { id: 'asc' },
        })
        expect(subjects).toEqual([
            { id: 'seed-region-subj-pineios', contributions: [{ speakerId: 'seed-region-person-governor' }] },
            { id: 'seed-region-subj-skiathos', contributions: [{ speakerId: 'seed-region-person-independent' }, { speakerId: 'seed-region-person-deputy' }] },
        ])
        const unlinked = await prisma.utterance.count({ where: { speakerSegment: { cityId }, discussionSubjectId: null } })
        expect(unlinked).toBe(0)
    })

    test('has a person on each of the two committees', async () => {
        const seats = await prisma.role.groupBy({
            by: ['administrativeBodyId'],
            where: { administrativeBody: { cityId, type: 'committee' } },
            _count: true,
            orderBy: { administrativeBodyId: 'asc' },
        })
        expect(seats.map(seat => seat.administrativeBodyId)).toEqual(['seed-region-committee', 'seed-region-committee-environment'])
    })

    test('stores a MultiPolygon outline, and each subject location is inside it', async () => {
        const [outline] = await prisma.$queryRaw<{ type: string; polygons: number }[]>`
            SELECT GeometryType(geometry) AS type, ST_NumGeometries(geometry)::int AS polygons FROM "City" WHERE id = ${cityId}`
        expect(outline).toEqual({ type: 'MULTIPOLYGON', polygons: 3 })

        const inside = await prisma.$queryRaw<{ text: string; inside: boolean }[]>`
            SELECT l.text, ST_Covers(c.geometry, l.coordinates) AS inside
            FROM "Subject" s JOIN "Location" l ON l.id = s."locationId" JOIN "City" c ON c.id = s."cityId"
            WHERE s."cityId" = ${cityId} ORDER BY l.text`
        expect(inside).toEqual([
            { text: 'Λιμάνι Σκιάθου', inside: true },
            { text: 'Πηνειός, Λάρισα', inside: true },
        ])
    })

    // A summarize replaces the contributions of a subject with new rows
    // (saveSubjectsForMeeting in src/lib/db/utils.ts). A later run of the
    // fixtures, as each start of the dev server does, must still pass.
    test('runs again after a summarize replaced the statements', async () => {
        const subjectId = 'seed-region-subj-skiathos'
        const statements = await prisma.speakerContribution.findMany({ where: { subjectId }, orderBy: { order: 'asc' } })
        await prisma.speakerContribution.deleteMany({ where: { subjectId } })
        await prisma.speakerContribution.createMany({
            data: statements.map(({ speakerId, text }, order) => ({ subjectId, speakerId, text, order })),
        })

        await ensureRegionFixture(prisma)

        const orders = await prisma.speakerContribution.findMany({
            where: { subject: { cityId } }, select: { subjectId: true, order: true }, orderBy: [{ subjectId: 'asc' }, { order: 'asc' }],
        })
        expect(orders).toEqual([
            { subjectId: 'seed-region-subj-pineios', order: 0 },
            { subjectId: 'seed-region-subj-skiathos', order: 0 },
            { subjectId: 'seed-region-subj-skiathos', order: 1 },
        ])
    })
})
