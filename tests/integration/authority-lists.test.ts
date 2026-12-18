/** @jest-environment node */
import { Realm } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { getAboutPageStats, getAllCitiesMinimal } from '@/lib/db/cities'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createCity } from '../helpers/factories'

describe('lists and counts that hold municipalities and regions (#994)', () => {
    beforeAll(async () => {
        await ensureTestDb()
        await resetDatabase(prisma)
        // The names sort each region before the municipality of the same status.
        await createCity({ id: 'region', name: 'Alpha', authorityType: 'region', status: 'supported', realm: Realm.greece })
        await createCity({ id: 'pending-region', name: 'Beta', authorityType: 'region', status: 'pending', realm: Realm.greece })
        await createCity({ id: 'municipality', name: 'Gamma', status: 'supported', realm: Realm.greece })
        await createCity({ id: 'pending-municipality', name: 'Delta', status: 'pending', realm: Realm.greece })
    })

    test('a city list has the municipalities first, then the regions', async () => {
        const cities = await getAllCitiesMinimal(Realm.greece)
        expect(cities.map(city => city.id)).toEqual(['municipality', 'pending-municipality', 'region', 'pending-region'])
    })

    test('the public number of municipalities does not count a region', async () => {
        expect((await getAboutPageStats()).municipalityCount).toBe(1)
    })
})
