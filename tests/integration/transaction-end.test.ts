/** @jest-environment node */
import type { PrismaClient } from '@prisma/client'
import { withClient } from '@opencouncil/seed-pipeline/catalog'
import prisma from '@/lib/db/prisma'
import { createPrismaClient } from '@/lib/db/createPrismaClient'
import { createCity, createPerson } from '../helpers/factories'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Holds the row lock of a person for `ms`. Resolves once the lock is taken, with the end of the hold. */
async function lockPerson(databaseUrl: string, personId: string, ms: number): Promise<{ released: Promise<void> }> {
    let locked!: () => void
    const taken = new Promise<void>((resolve) => { locked = resolve })
    const released = withClient(databaseUrl, async (client) => {
        await client.query('BEGIN')
        await client.query('SELECT 1 FROM "Person" WHERE id = $1 FOR UPDATE', [personId])
        locked()
        await sleep(ms)
        await client.query('COMMIT')
    })
    await Promise.race([taken, released])
    return { released }
}

/** Runs `work` on a client of its own, whose URL has these Prisma parameters. */
async function withPool<T>(databaseUrl: string, params: Record<string, string>, work: (client: PrismaClient) => Promise<T>): Promise<T> {
    const url = new URL(databaseUrl)
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
    const client = createPrismaClient(url.toString())
    try {
        return await work(client)
    } finally {
        await client.$disconnect()
    }
}

describe('the end of a transaction', () => {
    let databaseUrl: string

    beforeAll(async () => {
        ({ databaseUrl } = await ensureTestDb())
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('a nested write that passes the time limit leaves nothing behind', async () => {
        const city = await createCity()
        const person = await createPerson(city.id)
        const before = ['Mayor', 'Councillor']
        for (const name of before) {
            await prisma.role.create({ data: { personId: person.id, cityId: city.id, name } })
        }

        const { released } = await lockPerson(databaseUrl, person.id, 6_000)
        const replaced = prisma.$transaction(async (tx) => {
            await tx.role.deleteMany({ where: { personId: person.id } })
            // The update waits for the lock past the limit. The creates come after the ROLLBACK.
            await tx.person.update({
                where: { id: person.id },
                data: { name: 'Changed', roles: { create: [{ cityId: city.id, name: 'New 1' }, { cityId: city.id, name: 'New 2' }] } },
            })
        }, { timeout: 5_000 })

        await expect(replaced).rejects.toMatchObject({ code: 'P2028' })
        await released
        const roles = await prisma.role.findMany({ where: { personId: person.id }, orderBy: { createdAt: 'asc' } })
        expect(roles.map((role) => role.name)).toEqual(before)
    })

    // Prisma 7 ends an array transaction after 5 s. Prisma 5 let it wait.
    test('an array transaction waits for a row that is locked for longer than 5 seconds', async () => {
        const city = await createCity()
        const person = await createPerson(city.id)
        const { released } = await lockPerson(databaseUrl, person.id, 7_000)
        await prisma.$transaction([
            prisma.person.update({ where: { id: person.id }, data: { name: 'Changed' } }),
            prisma.role.create({ data: { personId: person.id, cityId: city.id, name: 'New' } }),
        ])
        await released
        const saved = await prisma.person.findUniqueOrThrow({ where: { id: person.id }, include: { roles: true } })
        expect([saved.name, saved.roles.map((role) => role.name)]).toEqual(['Changed', ['New']])
    })

    test('a write after a query timeout in a transaction is committed', async () => {
        await withPool(databaseUrl, { connection_limit: '1', socket_timeout: '1' }, async (client) => {
            await expect(client.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_sleep(3)`
            })).rejects.toThrow('Query read timeout')

            await client.user.create({ data: { email: 'after-timeout@integration.test' } })
            // The other pool reads it, so the write is not in an open transaction.
            expect(await prisma.user.count({ where: { email: 'after-timeout@integration.test' } })).toBe(1)
        })
    })

    test('a transaction that ends gives its connection back to the pool', async () => {
        await withPool(databaseUrl, { connection_limit: '1' }, async (client) => {
            const pids = new Set<number>()
            for (let i = 0; i < 20; i++) {
                await client.$transaction(async (tx) => {
                    const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
                    pids.add(pid)
                    if (i % 2) throw new Error('roll back')
                }).catch((error: Error) => expect(error.message).toBe('roll back'))
            }
            expect(pids.size).toBe(1)
        })
    })
})

describe('the start of a transaction', () => {
    /** Runs `start` while the only connection of the pool is busy for 4 s, twice the default `maxWait` of Prisma. */
    async function whilePoolIsFull<T>(start: (client: PrismaClient) => Promise<T>): Promise<T> {
        const { databaseUrl } = await ensureTestDb()
        return withPool(databaseUrl, { connection_limit: '1', pool_timeout: '20' }, async (client) => {
            let connected!: () => void
            const taken = new Promise<void>((resolve) => { connected = resolve })
            const busy = client.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT 1`
                connected()
                await sleep(4_000)
            }, { timeout: 20_000 })
            await Promise.race([taken, busy])
            const [, started] = await Promise.all([busy, start(client)])
            return started
        })
    }

    test('an array transaction waits for a connection of a full pool', async () => {
        await expect(whilePoolIsFull((client) => client.$transaction([client.user.count(), client.city.count()])))
            .resolves.toEqual([expect.any(Number), expect.any(Number)])
    })

    test('an interactive transaction waits for a connection of a full pool', async () => {
        await expect(whilePoolIsFull((client) => client.$transaction((tx) => tx.user.count())))
            .resolves.toEqual(expect.any(Number))
    })
})
