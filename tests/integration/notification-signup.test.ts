/** @jest-environment node */
import prisma from '@/lib/db/prisma'
import {
    deleteNotificationPreference,
    disableAllNotificationPreferences,
    followRegionOfPreference,
    getPhoneChannelState,
    getUserNotificationPreferences,
    saveNotificationPreferences,
    savePetition,
    setNotifyByPhoneForUser,
} from '@/lib/db/notifications'
import { getSignupPreference } from '@/lib/db/signup'
import { ForbiddenError, UnauthorizedError } from '@/lib/api/errors'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createAdministrativeBody, createCity, createTopic, createUser, signInAsSuperAdmin } from '../helpers/factories'
import { sendWelcomeEmail } from '../mocks/notificationsWelcome'
import { __setSessionEmail } from '../mocks/auth'

/**
 * The signup's delivery step and the profile switch write channel consent
 * through these; Notis reads it back through the notis_fanout_targets view.
 * The WhatsApp consent is the person's (User.notifyByPhone), the email
 * summary is the municipality's (NotificationPreference.notifyByEmail).
 */
describe('notification signup channel consent', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('saves the follow of a reader in a municipality without notifications on an ordinary row (#829)', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_quiet', supportsNotifications: false })
        const youth = await createAdministrativeBody(city.id, { name: 'ΔΣΝ', name_en: 'Youth', type: 'youthCouncil' })

        // The signup of such a municipality offers the youth council alone.
        expect((await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [], notifyByEmail: true, bodyIds: [youth.id] })).success).toBe(true)
        // The row holds the follow and nothing that names the scope: the
        // city's flag decides which of its meetings reach the row.
        expect(await getSignupPreference(admin.id, city.id)).toMatchObject({ locations: [], topics: [], bodies: [expect.objectContaining({ id: youth.id })], notifyByEmail: true })
    })

    test('writes the email flag on the preference and the WhatsApp consent on the person, on create and on update', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_city', supportsNotifications: true })
        const topic = await createTopic('ns_topic')

        const created = await saveNotificationPreferences({
            cityId: city.id,
            locations: [],
            topicIds: [topic.id],
            phone: '+306900000001',
            notifyByPhone: true,
            notifyByEmail: false,
        })
        expect(created.success).toBe(true)

        const first = await prisma.notificationPreference.findUniqueOrThrow({
            where: { userId_cityId: { userId: admin.id, cityId: city.id } },
        })
        expect(first.notifyByEmail).toBe(false)
        const user = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })
        expect(user).toMatchObject({ phone: '+306900000001', notifyByPhone: true })

        // Unticking WhatsApp sends no phone: the person loses the channel, the
        // account keeps its number.
        const updated = await saveNotificationPreferences({
            cityId: city.id,
            locations: [],
            topicIds: [],
            notifyByPhone: false,
            notifyByEmail: true,
        })
        expect(updated.success).toBe(true)
        const second = await prisma.notificationPreference.findUniqueOrThrow({
            where: { userId_cityId: { userId: admin.id, cityId: city.id } },
        })
        expect(second.notifyByEmail).toBe(true)
        expect(await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).toMatchObject({
            phone: '+306900000001',
            notifyByPhone: false,
        })
    })

    test('follows the secondary bodies of the city the reader ticked, and no other body (#829)', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_follow', supportsNotifications: true })
        const other = await createCity({ id: 'ns_follow_other', supportsNotifications: true })
        const youth = await createAdministrativeBody(city.id, { name: 'ΔΣΝ', name_en: 'Youth', type: 'youthCouncil' })
        const council = await createAdministrativeBody(city.id)
        const elsewhere = await createAdministrativeBody(other.id, { name: 'ΔΣΝ αλλού', name_en: 'Youth elsewhere', type: 'youthCouncil' })

        // A primary body and a body of another city are dropped, as an unknown topic is.
        const saved = await saveNotificationPreferences({
            cityId: city.id, locations: [], topicIds: [], notifyByEmail: true, bodyIds: [youth.id, council.id, elsewhere.id],
        })
        expect(saved.success).toBe(true)
        expect((await getSignupPreference(admin.id, city.id))!.bodies.map((b) => b.id)).toEqual([youth.id])

        // The list is the whole choice: an unticked body leaves.
        await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [], notifyByEmail: true, bodyIds: [] })
        expect((await getSignupPreference(admin.id, city.id))!.bodies).toEqual([])

        // An older caller that sends no list leaves the bodies as they are.
        await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [], notifyByEmail: true, bodyIds: [youth.id] })
        await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [] })
        expect((await getSignupPreference(admin.id, city.id))!.bodies.map((b) => b.id)).toEqual([youth.id])
    })

    test('the WhatsApp consent is one per person: a second municipality reads the same tick', async () => {
        const admin = await signInAsSuperAdmin()
        const a = await createCity({ id: 'ns_a', supportsNotifications: true })
        const b = await createCity({ id: 'ns_b', supportsNotifications: true })

        await saveNotificationPreferences({ cityId: a.id, locations: [], topicIds: [], phone: '+306900000002', notifyByPhone: true })
        await saveNotificationPreferences({ cityId: b.id, locations: [], topicIds: [], notifyByPhone: false, notifyByEmail: true })

        expect(await getPhoneChannelState(admin.id)).toEqual({ notifyByPhone: false, phone: '+306900000002' })
        expect(await prisma.notificationPreference.count({ where: { userId: admin.id } })).toBe(2)
    })

    test('refuses WhatsApp consent without a number to reach', async () => {
        await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_city2', supportsNotifications: true })

        const result = await saveNotificationPreferences({
            cityId: city.id,
            locations: [],
            topicIds: [],
            notifyByPhone: true,
            notifyByEmail: true,
        })

        expect(result).toEqual({ success: false, error: 'phone_empty' })
        expect(await prisma.notificationPreference.count()).toBe(0)
    })

    test('refuses an address on the machine domain before it creates an account', async () => {
        // The domain is reserved for machine accounts (#590): a public signup
        // must not create a person there, or take a label before its account.
        const city = await createCity({ id: 'ns_machine', supportsNotifications: true })
        const email = 'paola@machines.opencouncil.invalid'

        const signup = await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [], email, notifyByEmail: true })
        const petition = await savePetition({ cityId: city.id, isResident: true, isCitizen: false, email })

        expect(signup).toEqual({ success: false, error: 'Invalid input' })
        expect(petition).toEqual({ success: false, error: 'Invalid input' })
        expect(await prisma.user.count({ where: { email } })).toBe(0)
    })

    test('an older caller that sends no flags keeps the defaults', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_city3', supportsNotifications: true })
        await prisma.user.update({ where: { id: admin.id }, data: { notifyByPhone: false } })

        const result = await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [] })
        expect(result.success).toBe(true)

        const row = await prisma.notificationPreference.findUniqueOrThrow({
            where: { userId_cityId: { userId: admin.id, cityId: city.id } },
        })
        expect(row.notifyByEmail).toBe(true)
        // The person's consent is not touched by a caller that did not ask about it.
        expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).notifyByPhone).toBe(false)
    })

    test('the profile switch flips the one consent and reads it back', async () => {
        const admin = await signInAsSuperAdmin()
        await prisma.user.update({ where: { id: admin.id }, data: { phone: '+306900000003' } })

        expect(await getPhoneChannelState(admin.id)).toEqual({ notifyByPhone: true, phone: '+306900000003' })

        await setNotifyByPhoneForUser(admin.id, false)
        expect(await getPhoneChannelState(admin.id)).toEqual({ notifyByPhone: false, phone: '+306900000003' })

        await setNotifyByPhoneForUser(admin.id, true)
        expect((await getPhoneChannelState(admin.id)).notifyByPhone).toBe(true)
    })

    test("the email's «all notifications» link turns off every email summary and the WhatsApp consent", async () => {
        const admin = await signInAsSuperAdmin()
        const a = await createCity({ id: 'ns_off_a', supportsNotifications: true })
        const b = await createCity({ id: 'ns_off_b', supportsNotifications: true })
        await prisma.notificationPreference.createMany({
            data: [
                { userId: admin.id, cityId: a.id, notifyByEmail: true },
                { userId: admin.id, cityId: b.id, notifyByEmail: true },
            ],
        })

        await disableAllNotificationPreferences(admin.id)

        const rows = await prisma.notificationPreference.findMany({ where: { userId: admin.id } })
        expect(rows.map((r) => r.notifyByEmail)).toEqual([false, false])
        expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).notifyByPhone).toBe(false)
    })

    test('a place the reader removes is deleted, not only unlinked', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_places', supportsNotifications: true })
        const home = { text: 'Ευαγγελιστρίας 12, Φηρά 847 00, Ελλάδα', coordinates: [25.4318, 36.4166] as [number, number] }
        const work = { text: 'Καρτεράδος 847 00, Ελλάδα', coordinates: [25.44, 36.41] as [number, number] }

        await saveNotificationPreferences({ cityId: city.id, locations: [home, work], topicIds: [] })
        const before = await prisma.location.findMany({ select: { id: true, text: true } })
        expect(before.map((l) => l.text).sort()).toEqual([work.text, home.text].sort())

        await saveNotificationPreferences({ cityId: city.id, locations: [work], topicIds: [] })

        const after = await prisma.location.findMany({ select: { text: true } })
        expect(after.map((l) => l.text)).toEqual([work.text])
        const preference = await prisma.notificationPreference.findUniqueOrThrow({
            where: { userId_cityId: { userId: admin.id, cityId: city.id } },
            include: { locations: true },
        })
        expect(preference.locations.map((l) => l.text)).toEqual([work.text])
    })

    test('deleting a preference deletes its places', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'ns_delete', supportsNotifications: true })
        await saveNotificationPreferences({
            cityId: city.id,
            locations: [{ text: 'Φηρά 847 00, Ελλάδα', coordinates: [25.4318, 36.4166] }],
            topicIds: [],
        })
        const preference = await prisma.notificationPreference.findUniqueOrThrow({
            where: { userId_cityId: { userId: admin.id, cityId: city.id } },
        })

        await deleteNotificationPreference(preference.id, admin.id)

        expect(await prisma.location.count()).toBe(0)
    })
})

/**
 * The signup of a municipality offers its region behind a tick (#994). The
 * region is a second preference of the reader, with copies of the places, the
 * same topics and no bodies. The server finds the region; the client names none.
 */
describe('the region of the municipality at signup (#994)', () => {
    const place = { text: 'Φηρά 847 00, Ελλάδα', coordinates: [25.4318, 36.4166] as [number, number] }

    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        sendWelcomeEmail.mockClear()
    })

    const setUp = async (region: { supportsNotifications: boolean } = { supportsNotifications: true }) => {
        const reader = await signInAsSuperAdmin()
        const regionRow = await createCity({
            id: 'rg_region', name: 'Θεσσαλία', name_municipality: 'Περιφέρεια Θεσσαλίας',
            authorityType: 'region', supportsNotifications: region.supportsNotifications,
        })
        const city = await createCity({ id: 'rg_city', supportsNotifications: true, region: { connect: { id: regionRow.id } } })
        const topic = await createTopic('rg_topic')
        return { reader, region: regionRow, city, topic }
    }
    const preferenceOf = (userId: string, cityId: string) => prisma.notificationPreference.findUnique({
        where: { userId_cityId: { userId, cityId } },
        include: { locations: true, interests: true, bodies: true },
    })

    test('creates no preference for the region when the reader did not tick the offer', async () => {
        const { reader, region, city, topic } = await setUp()

        expect((await saveNotificationPreferences({ cityId: city.id, locations: [place], topicIds: [topic.id] })).success).toBe(true)

        expect(await preferenceOf(reader.id, region.id)).toBeNull()
        expect(sendWelcomeEmail).toHaveBeenCalledTimes(1)
        expect(sendWelcomeEmail).toHaveBeenCalledWith(reader.id, expect.objectContaining({ id: city.id }), null)
    })

    test('creates a second preference with copies of the places, the same topics and no bodies', async () => {
        const { reader, region, city, topic } = await setUp()
        const youth = await createAdministrativeBody(city.id, { name: 'ΔΣΝ', name_en: 'Youth', type: 'youthCouncil' })

        const result = await saveNotificationPreferences({
            cityId: city.id, locations: [place], topicIds: [topic.id], bodyIds: [youth.id], notifyByEmail: true, alsoRegion: true,
        })
        expect(result.success).toBe(true)

        const ofCity = await preferenceOf(reader.id, city.id)
        const ofRegion = await preferenceOf(reader.id, region.id)
        expect(ofRegion).toMatchObject({ notifyByEmail: true, bodies: [] })
        expect(ofRegion?.interests.map((t) => t.id)).toEqual([topic.id])
        expect(ofRegion?.locations.map((l) => l.text)).toEqual([place.text])
        // The place of the region is a row of its own: the reader can change
        // or delete one preference and the other keeps its places.
        expect(ofRegion?.locations[0].id).not.toBe(ofCity?.locations[0].id)
        const [{ same }] = await prisma.$queryRaw<{ same: boolean }[]>`
            SELECT ST_Equals(a.coordinates, b.coordinates) AS same
            FROM "Location" a, "Location" b
            WHERE a.id = ${ofCity!.locations[0].id} AND b.id = ${ofRegion!.locations[0].id}`
        expect(same).toBe(true)
        // One welcome email, and it names both.
        expect(sendWelcomeEmail).toHaveBeenCalledTimes(1)
        expect(sendWelcomeEmail).toHaveBeenCalledWith(reader.id, expect.objectContaining({ id: city.id }), expect.objectContaining({ id: region.id }))

        await deleteNotificationPreference(ofCity!.id, reader.id)
        expect((await preferenceOf(reader.id, region.id))?.locations).toHaveLength(1)
    })

    test('ignores the tick when the municipality has no region, or readers cannot follow the region', async () => {
        const { reader, region, city, topic } = await setUp({ supportsNotifications: false })
        const alone = await createCity({ id: 'rg_alone', supportsNotifications: true })

        expect((await saveNotificationPreferences({ cityId: city.id, locations: [place], topicIds: [topic.id], alsoRegion: true })).success).toBe(true)
        expect((await saveNotificationPreferences({ cityId: alone.id, locations: [], topicIds: [topic.id], alsoRegion: true })).success).toBe(true)

        expect(await preferenceOf(reader.id, region.id)).toBeNull()
        expect(await prisma.notificationPreference.count()).toBe(2)
    })

    test('leaves a preference that the reader already has for the region as it is', async () => {
        const { reader, region, city, topic } = await setUp()
        const other = await createTopic('rg_other_topic')
        await saveNotificationPreferences({ cityId: region.id, locations: [], topicIds: [other.id], notifyByEmail: false })
        sendWelcomeEmail.mockClear()

        expect((await saveNotificationPreferences({ cityId: city.id, locations: [place], topicIds: [topic.id], notifyByEmail: true, alsoRegion: true })).success).toBe(true)

        const ofRegion = await preferenceOf(reader.id, region.id)
        expect(ofRegion).toMatchObject({ notifyByEmail: false, locations: [] })
        expect(ofRegion?.interests.map((t) => t.id)).toEqual([other.id])
        expect(sendWelcomeEmail).toHaveBeenCalledWith(reader.id, expect.objectContaining({ id: city.id }), null)
    })

    test('adds the region when a subscriber of the municipality saves again with the tick', async () => {
        const { reader, region, city, topic } = await setUp()
        await saveNotificationPreferences({ cityId: city.id, locations: [place], topicIds: [topic.id] })
        sendWelcomeEmail.mockClear()

        expect((await saveNotificationPreferences({ cityId: city.id, locations: [place], topicIds: [topic.id], alsoRegion: true })).success).toBe(true)

        expect((await preferenceOf(reader.id, region.id))?.locations.map((l) => l.text)).toEqual([place.text])
        // The municipality is not new, so the email is about the region alone.
        expect(sendWelcomeEmail).toHaveBeenCalledTimes(1)
        expect(sendWelcomeEmail).toHaveBeenCalledWith(reader.id, expect.objectContaining({ id: region.id }))
    })

    test('the profile offers the region to a subscriber of the municipality, and one request follows it', async () => {
        const { reader, region, city, topic } = await setUp()
        await saveNotificationPreferences({ cityId: city.id, locations: [place], topicIds: [topic.id], notifyByEmail: true })
        sendWelcomeEmail.mockClear()

        const [listed] = await getUserNotificationPreferences(reader.id)
        expect(listed.regionOffer).toMatchObject({ id: region.id, name_municipality: 'Περιφέρεια Θεσσαλίας' })

        expect(await followRegionOfPreference(listed.id, reader.id)).toMatchObject({ id: region.id })

        const ofRegion = await preferenceOf(reader.id, region.id)
        expect(ofRegion).toMatchObject({ notifyByEmail: true, bodies: [] })
        expect(ofRegion?.interests.map((t) => t.id)).toEqual([topic.id])
        expect(ofRegion?.locations.map((l) => l.text)).toEqual([place.text])
        expect(sendWelcomeEmail).toHaveBeenCalledWith(reader.id, expect.objectContaining({ id: region.id }))
        // Both rows are in the list now, and neither offers a region.
        const after = await getUserNotificationPreferences(reader.id)
        expect(after.map((p) => p.regionOffer)).toEqual([null, null])
        // A second request adds nothing.
        expect(await followRegionOfPreference(listed.id, reader.id)).toBeNull()
        expect(await prisma.notificationPreference.count()).toBe(2)
    })

    test('the profile offers no region that readers cannot follow', async () => {
        const { reader, city, topic } = await setUp({ supportsNotifications: false })
        await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [topic.id] })
        const [listed] = await getUserNotificationPreferences(reader.id)
        expect(listed.regionOffer).toBeNull()
        expect(await followRegionOfPreference(listed.id, reader.id)).toBeNull()

    })

    test('refuses the preference of another reader, by the session and by the owner of the row', async () => {
        const { reader, city, topic } = await setUp()
        await saveNotificationPreferences({ cityId: city.id, locations: [], topicIds: [topic.id] })
        const [listed] = await getUserNotificationPreferences(reader.id)
        const stranger = await createUser('stranger@integration.test')

        // The session of the super admin passes the guard, so the row's owner decides.
        await expect(followRegionOfPreference(listed.id, stranger.id)).rejects.toThrow('Notification preference not found')
        // A reader with no admin role cannot act for another reader.
        __setSessionEmail(stranger.email)
        await expect(followRegionOfPreference(listed.id, reader.id)).rejects.toBeInstanceOf(ForbiddenError)
        __setSessionEmail(null)
        await expect(followRegionOfPreference(listed.id, reader.id)).rejects.toBeInstanceOf(UnauthorizedError)

        expect(await prisma.notificationPreference.count()).toBe(1)
    })
})

describe('petition other relation', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('stores the trimmed words, clears a blank one, and keeps the value when the field is absent', async () => {
        const admin = await signInAsSuperAdmin()
        const city = await createCity({ id: 'pt_city' })
        const read = () => prisma.petition.findUniqueOrThrow({
            where: { userId_cityId: { userId: admin.id, cityId: city.id } },
        })
        const base = { cityId: city.id, isResident: true, isCitizen: false }

        expect((await savePetition({ ...base, otherRelation: '  εργάζομαι εδώ  ' })).success).toBe(true)
        expect((await read()).other_relation).toBe('εργάζομαι εδώ')

        await savePetition(base)
        expect((await read()).other_relation).toBe('εργάζομαι εδώ')

        await savePetition({ ...base, otherRelation: '   ' })
        expect((await read()).other_relation).toBeNull()
    })

    test('refuses words over the limit before it writes', async () => {
        await signInAsSuperAdmin()
        const city = await createCity({ id: 'pt_long' })

        const result = await savePetition({ cityId: city.id, isResident: true, isCitizen: false, otherRelation: 'x'.repeat(121) })

        expect(result).toEqual({ success: false, error: 'Invalid input' })
        expect(await prisma.petition.count()).toBe(0)
    })
})
