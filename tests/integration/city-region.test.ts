/** @jest-environment node */
jest.mock('@/lib/cache/afterResponse', () => ({ revalidateAfterResponse: jest.fn() }))
import fs from 'fs'
import path from 'path'
import prisma from '@/lib/db/prisma'
import { editCityDirect } from '@/lib/db/citiesAdmin'
import { getNotificationRegionOf, getNotificationRegionsOf, listRegionsOfRealm } from '@/lib/db/cityRegion'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createCity } from '../helpers/factories'
import { splitSqlStatements } from '../helpers/sql'

const MIGRATION = path.join(__dirname, '../../prisma/migrations/20261223120000_city_region_id/migration.sql')
const CHECK_NAME = 'City_regionId_municipality_only'

/** The statement of the migration that adds the check constraint, without its comments. */
function checkStatement(): string {
    const statements = splitSqlStatements(fs.readFileSync(MIGRATION, 'utf8'))
        .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
        .filter((s) => s.includes(`ADD CONSTRAINT "${CHECK_NAME}"`))
    if (statements.length !== 1) throw new Error(`The migration has ${statements.length} statements that add ${CHECK_NAME}`)
    return statements[0]
}

/**
 * `City.regionId` links a municipality to its region (#994). The write path
 * checks the target, the database refuses a value on a region row, and the
 * read path gives a region only when readers can follow it.
 */
describe('the region of a municipality (#994)', () => {
    // The check constraint is written by hand in the migration. A test
    // database built with `prisma db push` knows nothing of it, so the test
    // replays that one statement. It drops the constraint first: a reused
    // database keeps an older definition otherwise.
    beforeAll(async () => {
        await ensureTestDb()
        await prisma.$executeRawUnsafe(`ALTER TABLE "City" DROP CONSTRAINT IF EXISTS "${CHECK_NAME}"`)
        await prisma.$executeRawUnsafe(checkStatement())
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        await createCity({ id: 'cr_region', name: 'Θεσσαλία', authorityType: 'region', supportsNotifications: true })
        await createCity({ id: 'cr_city', supportsNotifications: true, region: { connect: { id: 'cr_region' } } })
    })

    test('the form path links, clears and refuses with the same rules as update_city', async () => {
        await createCity({ id: 'cr_other' })

        await expect(editCityDirect('cr_other', { regionId: 'cr_city' })).rejects.toThrow('"cr_city" is a municipality')
        await expect(editCityDirect('cr_region', { regionId: 'cr_region' })).rejects.toThrow('A region cannot be part of a region')
        expect((await editCityDirect('cr_other', { regionId: 'cr_region' })).city.regionId).toBe('cr_region')
        expect((await editCityDirect('cr_other', { regionId: null })).city.regionId).toBeNull()
    })

    test('refuses a move of a municipality to another realm while it is part of a region', async () => {
        await expect(editCityDirect('cr_city', { realm: 'cyprus' })).rejects.toThrow('is in the realm greece')
        expect((await editCityDirect('cr_city', { realm: 'cyprus', regionId: null })).city).toMatchObject({ realm: 'cyprus', regionId: null })
    })

    test('the database refuses a regionId on a region row', async () => {
        await createCity({ id: 'cr_second_region', authorityType: 'region' })
        await expect(prisma.city.update({ where: { id: 'cr_second_region' }, data: { regionId: 'cr_region' } }))
            .rejects.toThrow('City_regionId_municipality_only')
    })

    test('a deleted region leaves its municipalities with no region', async () => {
        await prisma.city.delete({ where: { id: 'cr_region' } })
        expect((await prisma.city.findUniqueOrThrow({ where: { id: 'cr_city' } })).regionId).toBeNull()
    })

    test('gives the region to follow only when it supports notifications', async () => {
        expect(await getNotificationRegionOf('cr_city')).toMatchObject({ id: 'cr_region', name: 'Θεσσαλία' })
        expect(await getNotificationRegionOf('cr_region')).toBeNull()
        expect([...(await getNotificationRegionsOf(['cr_city', 'cr_region'])).keys()]).toEqual(['cr_city'])

        await prisma.city.update({ where: { id: 'cr_region' }, data: { supportsNotifications: false } })
        expect(await getNotificationRegionOf('cr_city')).toBeNull()
        expect((await getNotificationRegionsOf(['cr_city'])).size).toBe(0)
    })

    test('gives no region to a municipality without notifications, and none across realms', async () => {
        // Its readers follow bodies alone (#829): they have no places and no topics to give a region.
        await prisma.city.update({ where: { id: 'cr_city' }, data: { supportsNotifications: false } })
        expect(await getNotificationRegionOf('cr_city')).toBeNull()

        // A link that raw SQL left across two realms gives no offer.
        await prisma.city.update({ where: { id: 'cr_city' }, data: { supportsNotifications: true } })
        expect(await getNotificationRegionOf('cr_city')).not.toBeNull()
        await prisma.city.update({ where: { id: 'cr_region' }, data: { realm: 'cyprus' } })
        expect(await getNotificationRegionOf('cr_city')).toBeNull()
        expect((await getNotificationRegionsOf(['cr_city'])).size).toBe(0)
    })

    test('lists the regions of one realm for the city form', async () => {
        await createCity({ id: 'cr_abroad', authorityType: 'region', realm: 'cyprus' })
        expect((await listRegionsOfRealm('greece')).map((region) => region.id)).toEqual(['cr_region'])
    })
})
