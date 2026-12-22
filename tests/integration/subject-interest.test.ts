/** @jest-environment node */
import { followSubject, getRequestedSubject } from '@/lib/db/subjectInterest'
import { getSignupPreference } from '@/lib/db/signup'
import prisma from '@/lib/db/prisma'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createCity, createLocation, createMeeting, createNotificationPreference, createSubject, createTopic, createUser, signInAsSuperAdmin } from '../helpers/factories'

const CITY = 'si_city'

/** A released meeting with one subject that has a topic and a place, and a signed-in reader. */
async function setUp({ released = true } = {}) {
    await createCity({ id: CITY, supportsNotifications: true })
    await createMeeting(CITY, { id: 'm', released })
    const [parks, roads] = [await createTopic('si_parks'), await createTopic('si_roads')]
    const square = await createLocation({ id: 'si_square', text: 'Main square', lng: 23.74, lat: 38 })
    await createSubject('m', CITY, { id: 's', topicId: parks.id, locationId: square.id })
    const reader = await signInAsSuperAdmin()
    return { reader, parks, roads, square }
}

const saved = async (userId: string) => {
    const preference = (await getSignupPreference(userId, CITY))!
    return { topics: preference.topics.map((t) => t.id).sort(), places: preference.locations.map(({ text, coordinates }) => ({ text, coordinates })) }
}

describe('the topic and the place of a subject in a preference (#280)', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('adds both to what the reader has, once, with a place of their own', async () => {
        const { reader, roads } = await setUp()
        const home = await createLocation({ id: 'si_home', text: 'Home street', lng: 23.7, lat: 37.9 })
        await createNotificationPreference({ userId: reader.id, cityId: CITY, topicIds: [roads.id], locationIds: [home.id] })

        const first = await followSubject('s')
        expect(first.success && first.data.interests.map((t) => t.id).sort()).toEqual(['si_parks', 'si_roads'])
        expect((await followSubject('s')).success).toBe(true)

        const after = await saved(reader.id)
        expect(after.topics).toEqual(['si_parks', 'si_roads'])
        expect(after.places).toHaveLength(2)
        expect(after.places).toEqual(expect.arrayContaining([
            { text: 'Home street', coordinates: [23.7, 37.9] },
            { text: 'Main square', coordinates: [23.74, 38] },
        ]))
        // The place of the subject is a public record: no preference holds it.
        const subjectPlace = await prisma.location.findUniqueOrThrow({ where: { id: 'si_square' }, include: { notificationPreferences: true } })
        expect(subjectPlace.notificationPreferences).toEqual([])
    })

    test('a street gives the preference and the signup one point on it', async () => {
        const { reader } = await setUp()
        await prisma.$executeRaw`
            UPDATE "Location" SET type = 'lineString', coordinates = ST_SetSRID(ST_MakeLine(ST_MakePoint(23.70, 38), ST_MakePoint(23.74, 38)), 4326)
            WHERE id = 'si_square'
        `
        await createNotificationPreference({ userId: reader.id, cityId: CITY })
        expect((await followSubject('s')).success).toBe(true)

        const [place] = (await saved(reader.id)).places
        expect(place.coordinates[1]).toBeCloseTo(38)
        expect(place.coordinates[0]).toBeGreaterThanOrEqual(23.7)
        expect(place.coordinates[0]).toBeLessThanOrEqual(23.74)
        expect((await getRequestedSubject(CITY, 's'))?.location).toEqual(place)
        expect(await prisma.location.count({ where: { type: 'point', notificationPreferences: { some: {} } } })).toBe(1)
    })

    test('two presses at the same time add one place', async () => {
        const { reader, roads } = await setUp()
        await createNotificationPreference({ userId: reader.id, cityId: CITY, topicIds: [roads.id] })
        await Promise.all([followSubject('s'), followSubject('s')])
        expect((await saved(reader.id)).places).toHaveLength(1)
    })

    test('a preference for every topic keeps every topic', async () => {
        const { reader } = await setUp()
        await createNotificationPreference({ userId: reader.id, cityId: CITY })
        expect((await followSubject('s')).success).toBe(true)
        expect(await saved(reader.id)).toEqual({ topics: [], places: [{ text: 'Main square', coordinates: [23.74, 38] }] })
    })

    test('refuses a reader with no preference, and touches nobody else', async () => {
        const { roads } = await setUp()
        const other = await createUser('other@integration.test')
        await createNotificationPreference({ userId: other.id, cityId: CITY, topicIds: [roads.id] })
        expect(await followSubject('s')).toEqual({ success: false, error: 'not_subscribed' })
        expect(await saved(other.id)).toEqual({ topics: ['si_roads'], places: [] })
    })

    test('does not read a subject of a meeting that is not public', async () => {
        const { reader } = await setUp({ released: false })
        await createNotificationPreference({ userId: reader.id, cityId: CITY })
        expect(await followSubject('s')).toEqual({ success: false, error: 'not_found' })
        expect(await getRequestedSubject(CITY, 's')).toBeNull()
    })

    test('gives the signup the subject with its point, in its own municipality alone', async () => {
        await setUp()
        expect(await getRequestedSubject(CITY, 's')).toMatchObject({
            id: 's', meetingId: 'm', topicId: 'si_parks', location: { text: 'Main square', coordinates: [23.74, 38] },
        })
        expect(await getRequestedSubject('elsewhere', 's')).toBeNull()
        expect(await getRequestedSubject(CITY, 'no-such-subject')).toBeNull()
    })
})
