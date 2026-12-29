/** @jest-environment node */
// The map queries sit behind Next's cache, which has no store outside a request.
jest.mock('@/lib/cache/index', () => ({
    ...jest.requireActual('@/lib/cache/index'),
    createCache: <T>(fn: () => Promise<T>) => fn,
}))

import { Realm } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { getMapCitiesCached } from '@/lib/db/cities'
import { updateCityGeometryDirect } from '@/lib/db/citiesAdmin'
import { getGeneralSubjects, getMapSubjects } from '@/lib/db/subject'
import { isPointInGeometry } from '@/lib/geo'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createAdministrativeBody, createCity, createLocation, createMeeting, createSubject } from '../helpers/factories'

const REGION = 'a-region'
const MUNICIPALITY = 'y-municipality'

/**
 * A horseshoe that opens to the north, so its centroid is in the gap and not
 * on the surface. The bottom side has one vertex 0.003 degrees off the line:
 * the tolerance of a municipality keeps it and the tolerance of a region
 * removes it.
 */
function horseshoe(west: number): GeoJSON.Polygon {
    const x = (offset: number) => Number((west + offset).toFixed(3))
    return {
        type: 'Polygon',
        coordinates: [[
            [x(0), 38], [x(0.5), 37.997], [x(1), 38], [x(1), 39], [x(0.8), 39],
            [x(0.8), 38.2], [x(0.2), 38.2], [x(0.2), 39], [x(0), 39], [x(0), 38],
        ]],
    }
}
const REGION_OUTLINE = horseshoe(22)
const MUNICIPALITY_OUTLINE = horseshoe(24)

/** One released meeting with a subject at a location and a subject with no location. */
async function seedSubjects(cityId: string, location: { lng: number; lat: number }) {
    const body = await createAdministrativeBody(cityId, { type: 'council' })
    await createMeeting(cityId, { id: 'meeting', administrativeBodyId: body.id, released: true, dateTime: new Date(Date.now() - 86_400_000) })
    const place = await createLocation({ id: `${cityId}-place`, ...location })
    for (const subject of [{ id: `${cityId}-located`, locationId: place.id }, { id: `${cityId}-general` }]) {
        await createSubject('meeting', cityId, subject)
        await prisma.speakerContribution.create({ data: { subjectId: subject.id, text: 'Τοποθέτηση', speakerName: 'Ομιλητής' } })
    }
}

describe('map rows of a region and of a municipality (#994)', () => {
    beforeAll(async () => {
        await ensureTestDb()
        await resetDatabase(prisma)
        await createCity({ id: REGION, authorityType: 'region', status: 'supported', realm: Realm.greece })
        await createCity({ id: MUNICIPALITY, status: 'supported', realm: Realm.greece })
        await updateCityGeometryDirect(REGION, REGION_OUTLINE)
        await updateCityGeometryDirect(MUNICIPALITY, MUNICIPALITY_OUTLINE)
        await seedSubjects(REGION, { lng: 22.1, lat: 38.5 })
        await seedSubjects(MUNICIPALITY, { lng: 24.1, lat: 38.5 })
    })

    const mapCity = async (id: string) => {
        const row = (await getMapCitiesCached(Realm.greece)).find(city => city.id === id)
        if (!row?.geometry) throw new Error(`no map row with a boundary for ${id}`)
        return { ...row, geometry: row.geometry }
    }

    test('a map city row has the kind of authority', async () => {
        expect((await mapCity(REGION)).authorityType).toBe('region')
        expect((await mapCity(MUNICIPALITY)).authorityType).toBe('municipality')
    })

    test('the anchor of a region is on its surface, and the anchor of a municipality is its centroid', async () => {
        const region = await mapCity(REGION)
        expect(isPointInGeometry([region.lng, region.lat], REGION_OUTLINE)).toBe(true)

        const municipality = await mapCity(MUNICIPALITY)
        expect(municipality.lng).toBeCloseTo(24.5, 2)
        expect(municipality.lat).toBeCloseTo(38.41, 2)
        expect(isPointInGeometry([municipality.lng, municipality.lat], MUNICIPALITY_OUTLINE)).toBe(false)
    })

    test('the boundary of a region is simplified more than the boundary of a municipality', async () => {
        const points = (geometry: GeoJSON.Geometry) => (geometry.type === 'Polygon' ? geometry.coordinates[0].length : null)

        expect(points((await mapCity(MUNICIPALITY)).geometry)).toBe(10)
        expect(points((await mapCity(REGION)).geometry)).toBe(9)
    })

    test('the general subjects of an authority use the anchor of its map row', async () => {
        const rows = await getGeneralSubjects(Realm.greece, { allTime: true })

        for (const id of [REGION, MUNICIPALITY]) {
            const { lng, lat, authorityType } = await mapCity(id)
            const row = rows.find(general => general.cityId === id)
            expect(row).toMatchObject({ authorityType, lng, lat })
            expect(row?.subjects.map(subject => [subject.id, subject.authorityType])).toEqual([[`${id}-general`, authorityType]])
        }
    })

    test('a located subject row has the kind of its authority', async () => {
        const rows = await getMapSubjects(Realm.greece, { allTime: true })

        expect(rows.map(row => [row.id, row.authorityType]).sort()).toEqual([
            [`${REGION}-located`, 'region'],
            [`${MUNICIPALITY}-located`, 'municipality'],
        ])
    })
})
