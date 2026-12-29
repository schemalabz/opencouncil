/** @jest-environment node */
jest.mock('next/cache', () => ({
    revalidateTag: jest.fn(),
    revalidatePath: jest.fn(),
    // No Next.js cache in a test: the wrapped function runs every time.
    unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}))
import { Realm } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { updateCityGeometryDirect } from '@/lib/db/citiesAdmin'
import { mcpListNearbySubjects } from '@/lib/mcp/data'
import { mcpRealmStore, requestContext } from '@/lib/mcp/realm-context'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { boxGeometry, createAdministrativeBody, createCity, createLocation, createMeeting, createSubject } from '../helpers/factories'

// The id of the region sorts before the id of the municipality, so an order by id would put the region first.
const REGION = 'a-region'
const MUNICIPALITY = 'y-municipality'

const IN_MUNICIPALITY = { lng: 23.1, lat: 38.1 }
const IN_REGION_ONLY = { lng: 23.3, lat: 38.7 }
const OUTSIDE = { lng: 20, lat: 40 }

const asRequest = <T>(fn: () => Promise<T>) =>
    mcpRealmStore.run(requestContext(Realm.greece, 'opencouncil.gr', null), fn)

const nearby = (point: { lng: number; lat: number }) =>
    asRequest(() => mcpListNearbySubjects({ ...point, radiusMeters: 1000, limit: 10 }))

/** The answer for a point that a listed authority covers; the other answer has no `region`. */
async function nearbyCovered(point: { lng: number; lat: number }) {
    const result = await nearby(point)
    if (result.cityId === null) throw new Error(`no listed authority covers ${point.lng}, ${point.lat}`)
    return result
}

/** One released meeting with a subject near the point, a subject far from it and a subject with no location. */
async function seedAuthority(cityId: string, near: { lng: number; lat: number }, far: { lng: number; lat: number }) {
    const body = await createAdministrativeBody(cityId, { type: 'council' })
    await createMeeting(cityId, { id: 'meeting', administrativeBodyId: body.id, released: true, dateTime: new Date('2026-11-02T16:00:00Z') })
    const nearLocation = await createLocation({ id: `${cityId}-near`, ...near })
    const farLocation = await createLocation({ id: `${cityId}-far`, ...far })
    await createSubject('meeting', cityId, { id: `${cityId}-near`, name: 'Near', locationId: nearLocation.id })
    await createSubject('meeting', cityId, { id: `${cityId}-far`, name: 'Far', locationId: farLocation.id })
    await createSubject('meeting', cityId, { id: `${cityId}-wide`, name: 'Wide' })
}

describe('list_nearby_subjects where a region covers a municipality (#994)', () => {
    beforeAll(async () => {
        await ensureTestDb()
        await resetDatabase(prisma)
        await createCity({ id: REGION, name: 'Περιφέρεια', authorityType: 'region', status: 'supported', realm: Realm.greece })
        await createCity({ id: MUNICIPALITY, name: 'Δήμος', status: 'supported', realm: Realm.greece })
        await updateCityGeometryDirect(REGION, boxGeometry([22.5, 37.5, 24, 39]))
        await updateCityGeometryDirect(MUNICIPALITY, boxGeometry([23, 38, 23.2, 38.2]))
        // Each "far" location is inside the municipality, more than the radius from the point.
        await seedAuthority(MUNICIPALITY, { lng: 23.101, lat: 38.101 }, { lng: 23.19, lat: 38.19 })
        await seedAuthority(REGION, { lng: 23.102, lat: 38.1 }, { lng: 23.19, lat: 38.01 })
    })

    test('answers for the municipality at the top level and puts the region in its own block', async () => {
        const result = await nearbyCovered(IN_MUNICIPALITY)

        expect(result).toMatchObject({ cityId: MUNICIPALITY, cityName: 'Δήμος', authorityType: 'municipality', radiusMeters: 1000, meetingsScanned: 1, oldestMeetingScanned: '2026-11-02' })
        expect(result.subjects.map(subject => subject.id)).toEqual([`${MUNICIPALITY}-near`, `${MUNICIPALITY}-wide`])
        expect(result.subjects.map(subject => subject.distanceMeters == null)).toEqual([false, true])

        expect(result.region).toMatchObject({ cityId: REGION, cityName: 'Περιφέρεια', authorityType: 'region', meetingsScanned: 1, oldestMeetingScanned: '2026-11-02' })
        expect(result.region?.subjects.map(subject => subject.id)).toEqual([`${REGION}-near`, `${REGION}-wide`])
        expect(result.region?.subjects.map(subject => subject.distanceMeters == null)).toEqual([false, true])
        expect(result.region?.subjects.every(subject => subject.cityId === REGION)).toBe(true)
    })

    test('answers for the region at the top level when no listed municipality covers the point', async () => {
        const result = await nearbyCovered(IN_REGION_ONLY)

        expect(result).toMatchObject({ cityId: REGION, authorityType: 'region', region: null })
        expect(result.subjects.map(subject => subject.id)).toEqual([`${REGION}-wide`])
    })

    test('keeps the answer for a point that no listed authority covers', async () => {
        expect(await nearby(OUTSIDE)).toEqual({
            cityId: null,
            note: 'This point is not inside any municipality or region covered by OpenCouncil.',
            subjects: [],
        })
    })
})
