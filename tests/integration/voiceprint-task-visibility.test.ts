/** @jest-environment node */

import { Realm } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { getActiveTasks, getRecentTasks, getTasksForMeeting, getVoiceprintTasksForPerson } from '@/lib/db/tasks'
import { mcpGetMeeting } from '@/lib/mcp/data'
import { mcpRealmStore, requestContext } from '@/lib/mcp/realm-context'
import { __setSessionEmail } from '../mocks/auth'
import { resetDatabase } from '../helpers/test-db'
import { createCity, createGrant, createMeeting, createPerson, createTaskStatus, createUser, signInAsSuperAdmin } from '../helpers/factories'

/**
 * A voiceprint task holds a person's voice in its bodies, and its existence
 * tells that the person consented. Every list of tasks shows it to a
 * superadmin only: the meeting's task list on the site, the two lists of the
 * /admin/tasks panel, the person's voiceprint tasks, and get_meeting on the
 * MCP server. The real guard chain decides, from the seeded accounts.
 */
describe('who sees a voiceprint task', () => {
    let personId: string

    beforeEach(async () => {
        await resetDatabase(prisma)
        __setSessionEmail(null)
        await createCity({ id: 'c1' })
        await createMeeting('c1', { id: 'm1' })
        personId = (await createPerson('c1')).id
        await createTaskStatus('m1', 'c1', { type: 'transcribe' })
        await createTaskStatus('m1', 'c1', { type: 'generateVoiceprint', requestBody: JSON.stringify({ personId }), responseBody: '{"voiceprint":"[0.1]"}' })
    })

    /**
     * The types in the two lists of the /admin/tasks panel: the tasks that
     * run, and the tasks that ended. The tasks of beforeEach run, so one
     * ended task of each type joins them first.
     */
    const panelTypes = async () => {
        await createTaskStatus('m1', 'c1', { type: 'transcribe', status: 'succeeded' })
        await createTaskStatus('m1', 'c1', { type: 'generateVoiceprint', status: 'succeeded', requestBody: JSON.stringify({ personId }), responseBody: '{"voiceprint":"[0.1]"}' })
        return {
            active: (await getActiveTasks()).map((task) => task.type).sort(),
            recent: (await getRecentTasks()).tasks.map((task) => task.type).sort(),
        }
    }

    const siteTypes = async () => (await getTasksForMeeting('c1', 'm1')).map((task) => task.type).sort()
    const mcpTypes = async (userId: string) => {
        const meeting = await mcpRealmStore.run(requestContext(Realm.greece, 'opencouncil.gr', { userId }), () => mcpGetMeeting('c1', 'm1', { userId }))
        return (meeting.tasks ?? []).map((task) => task.type).sort()
    }

    test('a city admin sees no voiceprint task, on the site or on the MCP server', async () => {
        const admin = await createUser('city-admin@integration.test')
        await createGrant(admin.id, { cityId: 'c1' })
        __setSessionEmail(admin.email)

        expect(await siteTypes()).toEqual(['transcribe'])
        await expect(getVoiceprintTasksForPerson(personId)).rejects.toThrow()
        expect(await mcpTypes(admin.id)).toEqual(['transcribe'])
    })

    test('a realm admin sees no voiceprint task in the /admin/tasks panel', async () => {
        const admin = await createUser('realm-admin@integration.test')
        await createGrant(admin.id, { realm: Realm.greece })
        __setSessionEmail(admin.email)

        expect(await panelTypes()).toEqual({ active: ['transcribe'], recent: ['transcribe'] })
    })

    test('a superadmin sees it in the /admin/tasks panel', async () => {
        await signInAsSuperAdmin()

        const both = ['generateVoiceprint', 'transcribe']
        expect(await panelTypes()).toEqual({ active: both, recent: both })
    })

    test('a superadmin sees it everywhere', async () => {
        const admin = await signInAsSuperAdmin()

        expect(await siteTypes()).toEqual(['generateVoiceprint', 'transcribe'])
        expect((await getVoiceprintTasksForPerson(personId)).map((task) => task.type)).toEqual(['generateVoiceprint'])
        expect(await mcpTypes(admin.id)).toEqual(['generateVoiceprint', 'transcribe'])
    })

    test('every list gives the bodies as redactTask leaves them', async () => {
        const callbackUrl = 'https://opencouncil.gr/api/callback'
        for (const status of ['pending', 'succeeded']) {
            await createTaskStatus('m1', 'c1', {
                type: 'generateVoiceprint', status,
                requestBody: JSON.stringify({ personId, callbackUrl: `${callbackUrl}?token=x` }),
                responseBody: JSON.stringify({ audioUrl: 'https://cdn/a.mp3', voiceprint: 'x', duration: 30 }),
            })
        }
        await signInAsSuperAdmin()

        const lists = {
            active: await getActiveTasks(),
            recent: (await getRecentTasks()).tasks,
            meeting: await getTasksForMeeting('c1', 'm1'),
            person: await getVoiceprintTasksForPerson(personId),
        }
        for (const tasks of Object.values(lists)) {
            const bodies = tasks
                .filter((task) => task.requestBody.includes(callbackUrl))
                .map((task) => ({ request: JSON.parse(task.requestBody), response: JSON.parse(task.responseBody!) }))
            expect(bodies.length).toBeGreaterThan(0)
            for (const body of bodies) {
                expect(body).toEqual({ request: { personId, callbackUrl }, response: { audioUrl: 'https://cdn/a.mp3', duration: 30 } })
            }
        }
    })
})
