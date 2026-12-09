/** @jest-environment node */
const mockSendReviewAssignedEmail = jest.fn()
const mockSendEmail = jest.fn()
jest.mock('@/lib/email/reviewAssigned', () => ({
    sendReviewAssignedEmail: (...args: unknown[]) => mockSendReviewAssignedEmail(...args),
}))
jest.mock('@/lib/email/resend', () => ({
    sendEmail: (...args: unknown[]) => mockSendEmail(...args),
}))
// @react-email/render needs ESM module support that Jest does not enable.
jest.mock('@/lib/email/render', () => ({
    renderReactEmailToHtml: async (email: React.ReactElement) =>
        (jest.requireActual('react-dom/server') as typeof import('react-dom/server')).renderToStaticMarkup(email),
}))
const mockAfter = jest.fn((fn: () => unknown) => { void fn() })
jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: (fn: () => unknown) => mockAfter(fn) }))

import prisma from '@/lib/db/prisma'
import { setMeetingReviewer } from '@/lib/actions/reviews'
import { InvalidReviewerError, getSuperAdmins, setMeetingReviewer as storeMeetingReviewer } from '@/lib/db/meetingReviewers'
import { __setSessionEmail } from '../mocks/auth'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'
import { createCity, createMeeting, createUser, signInAsSuperAdmin } from '../helpers/factories'

describe('setMeetingReviewer', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        await createCity({ id: 'city1', status: 'supported' })
        await createMeeting('city1', { id: 'm1' })
        mockSendReviewAssignedEmail.mockReset()
        mockSendEmail.mockReset().mockResolvedValue({ success: true, message: 'sent' })
    })

    async function storedReviewerId() {
        const row = await prisma.meetingReviewer.findUnique({
            where: { meetingCityId_meetingId: { meetingCityId: 'city1', meetingId: 'm1' } },
        })
        return row?.userId ?? null
    }

    it('sets, changes and clears the reviewer of a meeting', async () => {
        await signInAsSuperAdmin()
        const first = await createUser('first@example.com', { isSuperAdmin: true })
        const second = await createUser('second@example.com', { isSuperAdmin: true })

        const assigned = await setMeetingReviewer('city1', 'm1', first.id)
        expect(assigned?.id).toBe(first.id)
        expect(await storedReviewerId()).toBe(first.id)

        await setMeetingReviewer('city1', 'm1', second.id)
        expect(await storedReviewerId()).toBe(second.id)
        expect(await prisma.meetingReviewer.count()).toBe(1)

        expect(await setMeetingReviewer('city1', 'm1', null)).toBeNull()
        expect(await storedReviewerId()).toBeNull()
    })

    it('rejects a target user who is not a superadmin', async () => {
        await signInAsSuperAdmin()
        const reader = await createUser('reader@example.com')

        await expect(setMeetingReviewer('city1', 'm1', reader.id)).rejects.toThrow(InvalidReviewerError)
        await expect(setMeetingReviewer('city1', 'm1', 'no-such-user')).rejects.toThrow(InvalidReviewerError)
        expect(await storedReviewerId()).toBeNull()
    })

    it('leaves machine accounts out of the reviewers, also when they are superadmins', async () => {
        await signInAsSuperAdmin()
        const person = await createUser('person@example.com', { isSuperAdmin: true })
        const machine = await createUser('machine@example.com', { isSuperAdmin: true, isMachine: true })

        const ids = (await getSuperAdmins()).map(u => u.id)
        expect(ids).toContain(person.id)
        expect(ids).not.toContain(machine.id)

        await expect(setMeetingReviewer('city1', 'm1', machine.id)).rejects.toThrow(InvalidReviewerError)
        expect(await storedReviewerId()).toBeNull()
    })

    it('rejects a caller who is not a superadmin', async () => {
        const cityAdmin = await createUser('cityadmin@example.com', {
            administers: { create: { cityId: 'city1' } },
        })
        const target = await createUser('target@example.com', { isSuperAdmin: true })
        __setSessionEmail(cityAdmin.email)

        await expect(setMeetingReviewer('city1', 'm1', target.id)).rejects.toThrow()
        expect(await storedReviewerId()).toBeNull()

        __setSessionEmail(null)
        await expect(setMeetingReviewer('city1', 'm1', target.id)).rejects.toThrow()
        expect(await storedReviewerId()).toBeNull()
    })

    it('emails the new reviewer, and not on a repeat, a self-assignment or a clear', async () => {
        const admin = await signInAsSuperAdmin()
        const reviewer = await createUser('reviewer@example.com', { isSuperAdmin: true })

        await setMeetingReviewer('city1', 'm1', reviewer.id)
        expect(mockSendReviewAssignedEmail).toHaveBeenCalledTimes(1)
        expect(mockSendReviewAssignedEmail).toHaveBeenCalledWith({
            cityId: 'city1',
            meetingId: 'm1',
            reviewer: { id: reviewer.id, name: reviewer.name, email: reviewer.email },
            assignedBy: admin.name,
        })

        await setMeetingReviewer('city1', 'm1', reviewer.id)
        await setMeetingReviewer('city1', 'm1', admin.id)
        await setMeetingReviewer('city1', 'm1', null)
        expect(mockSendReviewAssignedEmail).toHaveBeenCalledTimes(1)

        await setMeetingReviewer('city1', 'm1', reviewer.id)
        expect(mockSendReviewAssignedEmail).toHaveBeenCalledTimes(2)
    })

    it('names an assigner who has no name by the email address', async () => {
        const admin = await createUser('nameless@example.com', { isSuperAdmin: true, name: null })
        __setSessionEmail(admin.email)
        const reviewer = await createUser('reviewer@example.com', { isSuperAdmin: true })

        await setMeetingReviewer('city1', 'm1', reviewer.id)
        expect(mockSendReviewAssignedEmail).toHaveBeenCalledWith(expect.objectContaining({ assignedBy: 'nameless@example.com' }))
    })

    it('sends the email only after the action has returned', async () => {
        await signInAsSuperAdmin()
        const reviewer = await createUser('reviewer@example.com', { isSuperAdmin: true })
        const deferred: Array<() => unknown> = []
        mockAfter.mockImplementationOnce(fn => { deferred.push(fn) })

        await setMeetingReviewer('city1', 'm1', reviewer.id)
        expect(mockSendReviewAssignedEmail).not.toHaveBeenCalled()
        expect(deferred).toHaveLength(1)

        await deferred[0]()
        expect(mockSendReviewAssignedEmail).toHaveBeenCalledTimes(1)
    })

    it('reports who held the review before each change', async () => {
        const first = await createUser('first@example.com', { isSuperAdmin: true })
        const second = await createUser('second@example.com', { isSuperAdmin: true })
        const meeting = { cityId: 'city1', meetingId: 'm1' }

        expect((await storeMeetingReviewer(meeting, first.id)).previousReviewerId).toBeNull()
        expect((await storeMeetingReviewer(meeting, second.id)).previousReviewerId).toBe(first.id)
        expect(await storeMeetingReviewer(meeting, null)).toEqual({ reviewer: null, previousReviewerId: second.id })
    })

    it('sends no email when the assignment fails', async () => {
        await signInAsSuperAdmin()
        const reader = await createUser('reader@example.com')

        await expect(setMeetingReviewer('city1', 'm1', reader.id)).rejects.toThrow(InvalidReviewerError)
        expect(mockSendReviewAssignedEmail).not.toHaveBeenCalled()
    })
})

describe('sendReviewAssignedEmail', () => {
    const { sendReviewAssignedEmail } = jest.requireActual('@/lib/email/reviewAssigned') as typeof import('@/lib/email/reviewAssigned')
    const reviewer = { id: 'reviewer1', name: 'Μαρία Νικολάου', email: 'maria@example.com' }
    let consoleError: jest.SpyInstance

    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
        await createCity({ id: 'city1', status: 'supported', name_municipality: 'Δήμος Δοκιμής' })
        await createMeeting('city1', { id: 'm1' })
        mockSendEmail.mockReset().mockResolvedValue({ success: true, message: 'sent' })
        consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    })

    afterEach(() => {
        consoleError.mockRestore()
    })

    it('sends the reviewer the meeting, the city and the assigner', async () => {
        await sendReviewAssignedEmail({ cityId: 'city1', meetingId: 'm1', reviewer, assignedBy: 'Νίκος' })

        expect(mockSendEmail).toHaveBeenCalledTimes(1)
        const email = mockSendEmail.mock.calls[0][0]
        expect(email.to).toBe('maria@example.com')
        expect(email.subject).toMatch(/^Νέος έλεγχος: .*, Test City$/)
        expect(email.html).toContain('Δήμος Δοκιμής')
        expect(email.html).toContain('Νίκος σας ανέθεσε')
    })

    it('links to the transcript on the realm domain of the city, and to all reviews on the deployment', async () => {
        await sendReviewAssignedEmail({ cityId: 'city1', meetingId: 'm1', reviewer, assignedBy: null })
        const greek = mockSendEmail.mock.calls[0][0].html
        expect(greek).toContain('href="https://example.com/city1/m1/transcript?realm=greece"')
        expect(greek).toContain('href="https://example.com/admin/reviews"')

        const deployment = process.env.NEXTAUTH_URL
        process.env.NEXTAUTH_URL = 'https://opencouncil.gr'
        try {
            await createCity({ id: 'nicosia', status: 'supported', realm: 'cyprus' })
            await createMeeting('nicosia', { id: 'm1' })
            await sendReviewAssignedEmail({ cityId: 'nicosia', meetingId: 'm1', reviewer, assignedBy: null })
        } finally {
            process.env.NEXTAUTH_URL = deployment
        }
        const cyprus = mockSendEmail.mock.calls[1][0].html
        expect(cyprus).toContain('href="https://opencouncil.cy/nicosia/m1/transcript"')
        expect(cyprus).toContain('href="https://opencouncil.gr/admin/reviews"')
    })

    it('greets a reviewer with no name by the local part of the email address', async () => {
        await sendReviewAssignedEmail({ cityId: 'city1', meetingId: 'm1', reviewer: { ...reviewer, name: null }, assignedBy: null })
        expect(mockSendEmail.mock.calls[0][0].html).toContain('Γεια σας Maria,')
    })

    it('logs and sends nothing when the meeting is gone', async () => {
        await expect(sendReviewAssignedEmail({ cityId: 'city1', meetingId: 'gone', reviewer, assignedBy: null })).resolves.toBeUndefined()
        expect(mockSendEmail).not.toHaveBeenCalled()
        expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('no meeting city1/gone'))
    })

    it('logs and does not throw when the send throws', async () => {
        mockSendEmail.mockRejectedValue(new Error('Resend is down'))
        await expect(sendReviewAssignedEmail({ cityId: 'city1', meetingId: 'm1', reviewer, assignedBy: null })).resolves.toBeUndefined()
        expect(consoleError).toHaveBeenCalledWith('Error sending review assignment email:', expect.objectContaining({ message: 'Resend is down' }))
    })

    it('logs a send that Resend rejects', async () => {
        mockSendEmail.mockResolvedValue({ success: false, outcome: 'rejected', message: 'invalid address' })
        await sendReviewAssignedEmail({ cityId: 'city1', meetingId: 'm1', reviewer, assignedBy: null })
        expect(consoleError).toHaveBeenCalledWith('Review assignment email to user reviewer1 failed (rejected): invalid address')
    })
})
