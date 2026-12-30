/**
 * The grants of a scope (#875), on the rules of the body admins (#828): an
 * admin invites and revokes the grants of their scope. The cap and the
 * last-admin rule must hold when two requests arrive at the same time, so
 * these run against a real database. The last part checks what a body grant
 * reaches: the members of the body and the drafts of the body.
 */
import prisma from '@/lib/db/prisma'
import { BadRequestError } from '@/lib/api/errors'
import { inviteGrant, listGrants, renewInvites, revokeGrant, MAX_GRANTS_PER_SCOPE } from '@/lib/db/grants'
import { acceptPendingGrants, lockAccountGrants } from '@/lib/db/grantLifecycle'
import { sendInviteEmail } from '@/lib/auth/invite'
import { PENDING_GRANT_DAYS } from '@/lib/auth/rights'
import { editPerson } from '@/lib/db/people'
import { importBodyMembers, requireBody } from '@/lib/db/bodyMembers'
import { GET as listMeetings } from '@/app/api/cities/[cityId]/meetings/route'
import { NextRequest } from 'next/server'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createAdministrativeBody, createCity, createGrant, createMeeting, createUser } from '../helpers/factories'
import { __setSessionEmail } from '../mocks/auth'

jest.mock('@/lib/auth/invite', () => ({ sendInviteEmail: jest.fn().mockResolvedValue(true) }))

const CITY = 'bodycity'

let bodyId: string
let scope: { administrativeBodyId: string }

let admin: { id: string; email: string }

async function signInAsBodyAdmin() {
    admin = await createUser('secretary@integration.test')
    await createGrant(admin.id, scope)
    __setSessionEmail(admin.email)
    return admin
}

async function signInAsCityAdmin() {
    const mayor = await createUser('mayor@integration.test')
    await createGrant(mayor.id, { cityId: CITY })
    __setSessionEmail(mayor.email)
    return mayor
}

/** Accepted rows up to `total`: the open invites of a test are its own to count. */
async function fillBody(total: number) {
    const current = await prisma.administers.count({ where: { ...scope, revokedAt: null, acceptedAt: { not: null } } })
    for (let i = current; i < total; i++) {
        const user = await createUser(`filler${i}@integration.test`)
        await createGrant(user.id, scope)
    }
}

const invite = (email: string, role: 'admin' | 'records' = 'admin', target = scope) => inviteGrant({ email, role, scope: target })
const activeCount = () => prisma.administers.count({ where: { ...scope, revokedAt: null } })
const rejected = (results: PromiseSettledResult<unknown>[]) => results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')

describe('grants', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        await createCity({ id: CITY })
        bodyId = (await createAdministrativeBody(CITY, { name: 'Youth council', name_en: 'Youth council', type: 'committee' })).id
        scope = { administrativeBodyId: bodyId }
        await signInAsBodyAdmin()
    })

    it('holds the cap when invites of new emails arrive at the same time', async () => {
        await fillBody(MAX_GRANTS_PER_SCOPE - 1)

        const results = await Promise.allSettled(['a', 'b', 'c'].map(name => invite(`${name}@integration.test`)))

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
        for (const r of rejected(results)) {
            expect(r.reason).toBeInstanceOf(BadRequestError)
            expect(r.reason.message).toBe('cap')
        }
        expect(await activeCount()).toBe(MAX_GRANTS_PER_SCOPE)
    })

    it('counts an existing account against the cap, and a revoked grant not at all', async () => {
        await fillBody(MAX_GRANTS_PER_SCOPE)
        await createUser('existing@integration.test', { emailVerified: new Date() })
        await expect(invite('existing@integration.test')).rejects.toThrow('cap')

        const gone = await prisma.administers.findFirstOrThrow({ where: { ...scope, user: { email: 'filler5@integration.test' } } })
        await revokeGrant(gone.id)
        await expect(invite('existing@integration.test')).resolves.toMatchObject({ status: 'active', user: { email: 'existing@integration.test' } })
        expect(await activeCount()).toBe(MAX_GRANTS_PER_SCOPE)
    })

    it('counts people, not roles: a second role of a holder passes a full scope', async () => {
        await fillBody(MAX_GRANTS_PER_SCOPE)
        await expect(invite('filler5@integration.test', 'records')).resolves.toMatchObject({ role: 'records' })
        await expect(invite('newcomer@integration.test', 'records')).rejects.toThrow('cap')
    })

    it('refuses the same role on the same scope twice once accepted, and takes a second role', async () => {
        const first = await invite('filler@integration.test', 'records')
        expect(first).toMatchObject({ role: 'records', status: 'pending' })
        await acceptPendingGrants(first.user.id)
        await expect(invite('filler@integration.test', 'records')).rejects.toThrow('duplicate')
        await expect(invite('filler@integration.test', 'admin')).resolves.toMatchObject({ role: 'admin' })
        expect(await prisma.administers.count({ where: { ...scope, user: { email: 'filler@integration.test' } } })).toBe(2)
    })

    it('makes one account for one new email invited to two scopes at once', async () => {
        await signInAsCityAdmin()
        const other = await createAdministrativeBody(CITY, { name: 'Other', name_en: 'Other', type: 'committee' })

        const results = await Promise.all([
            invite('twice@integration.test'),
            invite('twice@integration.test', 'admin', { administrativeBodyId: other.id }),
        ])

        expect(results.map(r => r.status)).toEqual(['pending', 'pending'])
        expect(await prisma.user.count({ where: { email: 'twice@integration.test' } })).toBe(1)
        expect(await prisma.administers.count({ where: { user: { email: 'twice@integration.test' } } })).toBe(2)
    })

    it('does not let two admins who revoke each other at once leave the body with none', async () => {
        const other = await createUser('colleague@integration.test')
        const theirs = await createGrant(other.id, scope)
        const mine = await prisma.administers.findFirstOrThrow({ where: { ...scope, userId: admin.id } })

        const results = await Promise.allSettled([revokeGrant(theirs.id), revokeGrant(mine.id)])

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
        expect(rejected(results).map(r => r.reason.message)).toEqual(['last-admin'])
        expect(await activeCount()).toBe(1)
    })

    it('lets a city admin revoke the last admin of the body', async () => {
        const mine = await prisma.administers.findFirstOrThrow({ where: { ...scope, userId: admin.id } })
        await expect(revokeGrant(mine.id)).rejects.toThrow('last-admin')

        const mayor = await signInAsCityAdmin()
        await revokeGrant(mine.id)

        const row = await prisma.administers.findUniqueOrThrow({ where: { id: mine.id } })
        expect(row.revokedAt).toBeInstanceOf(Date)
        expect(row.revokedById).toBe(mayor.id)
        expect(await activeCount()).toBe(0)
    })

    it('keeps a revoked row, out of the list until asked for', async () => {
        const other = await createUser('colleague@integration.test')
        const theirs = await createGrant(other.id, scope)
        await revokeGrant(theirs.id)

        expect(await prisma.administers.count({ where: { id: theirs.id } })).toBe(1)
        // The city admin who reads the list holds a grant of the city too: newest first.
        await signInAsCityAdmin()
        const live = await listGrants({ realms: null, cityId: CITY })
        expect(live.map(g => [g.user.email, g.status])).toEqual([
            ['mayor@integration.test', 'active'],
            ['secretary@integration.test', 'active'],
        ])
        const all = await listGrants({ realms: null, cityId: CITY, includeRevoked: true })
        expect(all.map(g => [g.user.email, g.status])).toEqual([
            ['mayor@integration.test', 'active'],
            ['secretary@integration.test', 'active'],
            ['colleague@integration.test', 'revoked'],
        ])
        expect(all[2].revokedBy?.id).toBe(admin.id)
    })

    describe('the invite lifecycle', () => {
        const mockSend = sendInviteEmail as jest.Mock
        const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000)
        const rowOf = (email: string) => prisma.administers.findFirstOrThrow({ where: { ...scope, revokedAt: null, user: { email } } })

        beforeEach(() => mockSend.mockClear())

        it('keeps the grant of a new email pending until the first sign-in, which takes it up', async () => {
            const invited = await invite('new@integration.test')
            expect(invited).toMatchObject({ status: 'pending', acceptedAt: null, inviteEmailSent: true })
            expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ email: 'new@integration.test', pending: true, invitedBy: 'secretary@integration.test' }))

            expect(await acceptPendingGrants(invited.user.id)).toBe(1)
            expect((await rowOf('new@integration.test')).acceptedAt).toBeInstanceOf(Date)
            expect(await acceptPendingGrants(invited.user.id)).toBe(0)
        })

        it('gives an account that signed in before the grant at once, with a notice', async () => {
            await createUser('veteran@integration.test', { emailVerified: new Date() })
            await expect(invite('veteran@integration.test')).resolves.toMatchObject({ status: 'active' })
            expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ email: 'veteran@integration.test', pending: false }))
        })

        it('resends by renewing the pending row in place, and refuses once the row is accepted', async () => {
            const first = await invite('slow@integration.test')
            await prisma.administers.update({ where: { id: first.id }, data: { createdAt: daysAgo(3) } })
            const second = await invite('slow@integration.test')
            // One row, so the history holds no withdrawn invite for a resend.
            expect(second.id).toBe(first.id)
            expect(second.status).toBe('pending')
            const renewed = await prisma.administers.findUniqueOrThrow({ where: { id: first.id } })
            expect(renewed.revokedAt).toBeNull()
            expect(renewed.createdAt.getTime()).toBeGreaterThan(daysAgo(1).getTime())
            expect(await prisma.administers.count({ where: { userId: second.user.id } })).toBe(1)
            expect(mockSend).toHaveBeenCalledTimes(2)

            await acceptPendingGrants(second.user.id)
            await expect(invite('slow@integration.test')).rejects.toThrow('duplicate')
        })

        it('lets an expired invite lapse: a sign-in leaves it, the cap forgets it, a resend renews it', async () => {
            const expired = await invite('late@integration.test')
            await prisma.administers.update({ where: { id: expired.id }, data: { createdAt: daysAgo(PENDING_GRANT_DAYS + 1) } })
            expect((await listGrants({ realms: null, cityId: CITY })).find(g => g.id === expired.id)?.status).toBe('expired')

            expect(await acceptPendingGrants(expired.user.id)).toBe(0)

            // One place left, and the expired invite does not hold it.
            await fillBody(MAX_GRANTS_PER_SCOPE - 1)
            await expect(invite('newcomer@integration.test')).resolves.toMatchObject({ status: 'pending' })
            await expect(invite('other@integration.test')).rejects.toThrow('cap')
            await expect(invite('late@integration.test')).rejects.toThrow('cap')

            // The resend renews the expired row, once there is a place for it.
            await revokeGrant((await rowOf('newcomer@integration.test')).id)
            const again = await invite('late@integration.test')
            expect(again).toMatchObject({ id: expired.id, status: 'pending' })
            expect(await acceptPendingGrants(expired.user.id)).toBe(1)
        })

        it('takes up an invite that lands while the first sign-in waits on the account', async () => {
            const invitee = await createUser('racer@integration.test')
            let signIn: Promise<number> = Promise.resolve(-1)
            await prisma.$transaction(async (tx) => {
                // An invite that read the account before the sign-in, and writes after it started.
                await lockAccountGrants(tx, invitee.id)
                signIn = acceptPendingGrants(invitee.id)
                await new Promise((resolve) => setTimeout(resolve, 200))
                await tx.administers.create({ data: { ...scope, userId: invitee.id, role: 'admin', acceptedAt: null } })
            })
            expect(await signIn).toBe(1)
            expect((await rowOf('racer@integration.test')).acceptedAt).toBeInstanceOf(Date)
        })

        it('renews an expired invite from the users page only while its scope has a place', async () => {
            const expired = await invite('late@integration.test')
            await prisma.administers.update({ where: { id: expired.id }, data: { createdAt: daysAgo(PENDING_GRANT_DAYS + 1) } })
            await fillBody(MAX_GRANTS_PER_SCOPE)

            await expect(renewInvites(expired.user.id)).rejects.toThrow()
            __setSessionEmail((await createUser('root@integration.test', { isSuperAdmin: true })).email)
            expect(await renewInvites(expired.user.id)).toEqual({ waiting: 0, accepted: 0 })
            expect((await prisma.administers.findUniqueOrThrow({ where: { id: expired.id } })).createdAt.getTime()).toBeLessThan(daysAgo(PENDING_GRANT_DAYS).getTime())

            const filler = await prisma.administers.findFirstOrThrow({ where: { ...scope, user: { email: { startsWith: 'filler' } } } })
            await prisma.administers.update({ where: { id: filler.id }, data: { revokedAt: new Date() } })
            expect(await renewInvites(expired.user.id)).toEqual({ waiting: 1, accepted: 0 })
            expect(await acceptPendingGrants(expired.user.id)).toBe(1)
        })

        it('gives the role at once on a resend to an account that signed in after the invite expired', async () => {
            const expired = await invite('late@integration.test')
            await prisma.administers.update({ where: { id: expired.id }, data: { createdAt: daysAgo(PENDING_GRANT_DAYS + 1) } })
            await prisma.user.update({ where: { id: expired.user.id }, data: { emailVerified: new Date() } })
            expect(await acceptPendingGrants(expired.user.id)).toBe(0)

            __setSessionEmail((await createUser('root@integration.test', { isSuperAdmin: true })).email)
            expect(await renewInvites(expired.user.id)).toEqual({ waiting: 0, accepted: 1 })
            expect((await rowOf('late@integration.test')).acceptedAt).toBeInstanceOf(Date)
        })

        it('keeps the last admin when their first sign-in runs into the revoke of their invite', async () => {
            const invited = await invite('successor@integration.test')
            // The successor signs in and the first admin leaves, after the
            // revoke read the invite as pending and before it got the lock.
            let revoke: Promise<PromiseSettledResult<void>[]> = Promise.resolve([])
            await prisma.$transaction(async (tx) => {
                await lockAccountGrants(tx, invited.user.id)
                revoke = Promise.allSettled([revokeGrant(invited.id)])
                await new Promise((resolve) => setTimeout(resolve, 200))
                await tx.administers.update({ where: { id: invited.id }, data: { acceptedAt: new Date() } })
                await tx.administers.updateMany({ where: { ...scope, userId: admin.id }, data: { revokedAt: new Date() } })
            })
            expect(rejected(await revoke).map(r => r.reason.message)).toEqual(['last-admin'])
            expect((await rowOf('successor@integration.test')).revokedAt).toBeNull()
        })

        it('counts an open invite against the cap', async () => {
            await fillBody(MAX_GRANTS_PER_SCOPE - 1)
            await invite('open@integration.test')
            await expect(invite('newcomer@integration.test')).rejects.toThrow('cap')
        })

        it('lets a body admin list the rows of their body and no other', async () => {
            const other = await createAdministrativeBody(CITY, { name: 'Other', name_en: 'Other', type: 'committee' })
            const outsider = await createUser('outsider@integration.test')
            await createGrant(outsider.id, { administrativeBodyId: other.id })
            const rows = await listGrants({ realms: null, cityId: CITY })
            expect(rows.map(g => g.user.email)).toEqual(['secretary@integration.test'])
        })
    })

    describe('the members of the body', () => {
        const details = { name: 'Member', name_en: 'Member', name_short: 'M', name_short_en: 'M', profileUrl: null }
        const role = { name: null, name_en: null, isHead: false, startDate: null, endDate: null, electedOrder: null }
        const personWithRoles = (roles: { cityId?: string; administrativeBodyId?: string; name?: string }[]) =>
            prisma.person.create({ data: { ...details, profileUrl: undefined, cityId: CITY, roles: { create: roles } } })

        it('lets a body admin replace the roles of a person whose roles are all on their body', async () => {
            const person = await personWithRoles([{ administrativeBodyId: bodyId, name: 'Old' }])
            await editPerson(person.id, { ...details, roles: [{ ...role, administrativeBodyId: bodyId, name: 'New' }] })
            expect((await prisma.role.findMany({ where: { personId: person.id } })).map(role => role.name)).toEqual(['New'])
        })

        it('keeps the roles of one save when several saves of a person arrive at the same time', async () => {
            const person = await personWithRoles([{ administrativeBodyId: bodyId, name: 'Old' }])
            await Promise.all(['A', 'B', 'C', 'D'].map(name =>
                editPerson(person.id, { ...details, name, roles: [{ ...role, administrativeBodyId: bodyId, name }] })
            ))
            const saved = await prisma.person.findUniqueOrThrow({ where: { id: person.id }, include: { roles: true } })
            expect(saved.roles.map(role => role.name)).toEqual([saved.name])
        })

        it('adds each member once when the same list is imported several times at the same time', async () => {
            const body = await requireBody(CITY, bodyId)
            const entries = ['Anna', 'Nikos'].map(name => ({ name, name_en: name, name_short: name, name_short_en: name, roleName: null, roleName_en: null, isHead: false }))
            const results = await Promise.all([1, 2, 3, 4].map(() => importBodyMembers(body, entries)))
            expect(results.reduce((sum, result) => sum + result.created, 0)).toBe(2)
            const members = await prisma.person.findMany({ where: { cityId: CITY }, include: { roles: true }, orderBy: { name: 'asc' } })
            expect(members.map(member => [member.name, member.roles.length])).toEqual([['Anna', 1], ['Nikos', 1]])
        })

        // An account with a body row and a person row passes the person check.
        // The role gate must still refuse a person with a role outside the body.
        it('does not let a body admin with a person row replace the roles of a councillor', async () => {
            const councillor = await personWithRoles([{ cityId: CITY, name: 'Mayor' }, { administrativeBodyId: bodyId }])
            await createGrant(admin.id, { personId: councillor.id })
            await expect(editPerson(councillor.id, { ...details, roles: [{ ...role, administrativeBodyId: bodyId }] }))
                .rejects.toThrow('outside the bodies you administer')
            expect(await prisma.role.count({ where: { personId: councillor.id, name: 'Mayor' } })).toBe(1)
        })
    })

    describe('the meeting list with includeUnreleased', () => {
        const request = () => new NextRequest(`http://localhost/api/cities/${CITY}/meetings?includeUnreleased=true`)
        const params = { params: Promise.resolve({ cityId: CITY }) }

        it("gives a body admin the drafts of their body and no other", async () => {
            const otherBody = await createAdministrativeBody(CITY, { name: 'Other', name_en: 'Other', type: 'committee' })
            await createMeeting(CITY, { id: 'ours', administrativeBodyId: bodyId, released: false })
            await createMeeting(CITY, { id: 'theirs', administrativeBodyId: otherBody.id, released: false })
            await createMeeting(CITY, { id: 'public', administrativeBodyId: otherBody.id, released: true })
            const response = await listMeetings(request(), params)
            expect(response.status).toBe(200)
            expect((await response.json() as { id: string }[]).map(meeting => meeting.id).sort()).toEqual(['ours', 'public'])
        })

        it('gives the municipal minutes of their own meetings only (#876)', async () => {
            const otherBody = await createAdministrativeBody(CITY, { name: 'Άλλη', name_en: 'Other', type: 'committee' })
            await createMeeting(CITY, { id: 'ours', administrativeBodyId: bodyId, released: false, municipalMinutesUrl: 'https://example.com/ours.pdf' })
            await createMeeting(CITY, { id: 'public', administrativeBodyId: otherBody.id, released: true, municipalMinutesUrl: 'https://example.com/private.pdf' })
            await createMeeting(CITY, { id: 'city', administrativeBodyId: null, released: true, municipalMinutesUrl: 'https://example.com/city.pdf' })

            const rows = await (await listMeetings(request(), params)).json() as { id: string; municipalMinutesUrl: string | null }[]
            expect(Object.fromEntries(rows.map(row => [row.id, row.municipalMinutesUrl]))).toEqual({
                ours: 'https://example.com/ours.pdf',
                public: null,
                city: null,
            })
        })

        it('refuses a reader', async () => {
            __setSessionEmail(null)
            expect((await listMeetings(request(), params)).status).toBe(401)
        })
    })
})
