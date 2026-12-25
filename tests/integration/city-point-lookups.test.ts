/** @jest-environment node */
import { Realm } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { getCityAtPoint, getCityIdContainingPoint, getListedAuthoritiesAtPoint } from '@/lib/db/cities'
import { updateCityGeometryDirect } from '@/lib/db/citiesAdmin'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { boxGeometry, createCity } from '../helpers/factories'

// The ids sort the region before the municipalities. A lookup that orders by id
// would return the region.
const REGION = 'a-region'
const PENDING_REGION = 'b-pending-region'
// A region outline that is smaller than the municipality around it. A lookup that
// orders by area only would return this region.
const SMALL_REGION = 'c-small-region'
const LARGE_MUNICIPALITY = 'x-large-municipality'
const MUNICIPALITY = 'y-municipality'
const PENDING_MUNICIPALITY = 'z-pending-municipality'

const IN_MUNICIPALITY: [number, number] = [23.1, 38.1]
const IN_PENDING_MUNICIPALITY: [number, number] = [23.5, 38.1]
const IN_REGION_ONLY: [number, number] = [23.3, 38.7]
const IN_PENDING_REGION_ONLY: [number, number] = [25.5, 35.5]
const IN_SMALL_REGION: [number, number] = [21.5, 38.5]
const OUTSIDE: [number, number] = [20, 40]

describe('point lookups where a region covers municipalities (#994)', () => {
    beforeAll(async () => {
        await ensureTestDb()
        await resetDatabase(prisma)
        await createCity({ id: REGION, authorityType: 'region', status: 'supported', realm: Realm.greece })
        await createCity({ id: PENDING_REGION, authorityType: 'region', status: 'pending', realm: Realm.greece })
        await createCity({ id: MUNICIPALITY, status: 'supported', realm: Realm.greece })
        await createCity({ id: PENDING_MUNICIPALITY, status: 'pending', realm: Realm.greece })
        await updateCityGeometryDirect(REGION, boxGeometry([22.5, 37.5, 24, 39]))
        await updateCityGeometryDirect(PENDING_REGION, boxGeometry([25, 35, 26, 36]))
        await updateCityGeometryDirect(MUNICIPALITY, boxGeometry([23, 38, 23.2, 38.2]))
        await updateCityGeometryDirect(PENDING_MUNICIPALITY, boxGeometry([23.4, 38, 23.6, 38.2]))
        await createCity({ id: SMALL_REGION, authorityType: 'region', status: 'supported', realm: Realm.greece })
        await createCity({ id: LARGE_MUNICIPALITY, status: 'supported', realm: Realm.greece })
        await updateCityGeometryDirect(SMALL_REGION, boxGeometry([21.4, 38.4, 21.6, 38.6]))
        await updateCityGeometryDirect(LARGE_MUNICIPALITY, boxGeometry([21, 38, 22, 39]))
    })

    describe('getCityIdContainingPoint', () => {
        test('returns the municipality for a point inside a municipality and a region', async () => {
            expect(await getCityIdContainingPoint(IN_MUNICIPALITY)).toBe(MUNICIPALITY)
        })

        test('returns the municipality when the region outline is the smaller one', async () => {
            expect(await getCityIdContainingPoint(IN_SMALL_REGION)).toBe(LARGE_MUNICIPALITY)
        })

        test('returns the region for a point that no listed municipality covers', async () => {
            expect(await getCityIdContainingPoint(IN_REGION_ONLY)).toBe(REGION)
            expect(await getCityIdContainingPoint(IN_PENDING_MUNICIPALITY)).toBe(REGION)
        })

        test('returns null for a point that only a pending region covers', async () => {
            expect(await getCityIdContainingPoint(IN_PENDING_REGION_ONLY)).toBeNull()
            expect(await getCityIdContainingPoint(OUTSIDE)).toBeNull()
        })
    })

    describe('getListedAuthoritiesAtPoint', () => {
        const at = async ([lng, lat]: [number, number]) =>
            (await getListedAuthoritiesAtPoint(Realm.greece, lng, lat)).map(authority => authority.id)

        test('lists the municipality first and then its region', async () => {
            expect(await at(IN_MUNICIPALITY)).toEqual([MUNICIPALITY, REGION])
        })

        test('lists the municipality first when the region outline is the smaller one', async () => {
            expect(await at(IN_SMALL_REGION)).toEqual([LARGE_MUNICIPALITY, SMALL_REGION])
        })

        test('lists the region only for a point that no listed municipality covers', async () => {
            expect(await at(IN_REGION_ONLY)).toEqual([REGION])
            expect(await at(IN_PENDING_REGION_ONLY)).toEqual([])
        })
    })

    describe('getCityAtPoint', () => {
        const at = async ([lng, lat]: [number, number]) => (await getCityAtPoint(Realm.greece, lng, lat))?.id ?? null

        test('returns the municipality for a point inside a municipality and a region', async () => {
            expect(await at(IN_MUNICIPALITY)).toBe(MUNICIPALITY)
            expect(await at(IN_PENDING_MUNICIPALITY)).toBe(PENDING_MUNICIPALITY)
        })

        test('never returns a region', async () => {
            expect(await at(IN_REGION_ONLY)).toBeNull()
            expect(await at(IN_PENDING_REGION_ONLY)).toBeNull()
        })
    })
})
