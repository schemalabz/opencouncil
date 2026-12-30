/** @jest-environment node */
import prisma from '@/lib/db/prisma'
import { serializableOnce } from '@/lib/db/serializable'
import { ensureTestDb, resetDatabase } from '../helpers/test-db'

/** Opens when `count` callers have arrived, and stays open. */
function gate(count: number) {
    let open!: () => void
    const opened = new Promise<void>((resolve) => { open = resolve })
    let arrived = 0
    return () => {
        if (++arrived === count) open()
        return opened
    }
}

describe('serializableOnce', () => {
    beforeAll(async () => {
        await ensureTestDb()
    })

    beforeEach(async () => {
        await resetDatabase(prisma)
    })

    test('retries the loser of a conflict that Postgres reports at COMMIT', async () => {
        const ids = ['winner', 'loser']
        await prisma.user.createMany({ data: ids.map((id) => ({ id, email: `${id}@example.test` })) })
        const bothRead = gate(2)
        const bothWrote = gate(2)
        let attempts = 0

        // Each writer reads both rows and changes one. No statement fails: only
        // a COMMIT can see that the two transactions depend on each other.
        const write = (id: string, beforeCommit: () => Promise<unknown>) =>
            serializableOnce(
                async (tx) => {
                    attempts++
                    await tx.user.findMany({ where: { id: { in: ids } } })
                    await bothRead()
                    await tx.user.update({ where: { id }, data: { name: 'written' } })
                    await bothWrote()
                    await beforeCommit()
                    return 'done'
                },
                () => 'unique conflict',
            )
        const winner = write('winner', async () => {})
        const loser = write('loser', () => winner)

        expect(await Promise.all([winner, loser])).toEqual(['done', 'done'])
        expect(attempts).toBe(3)
        expect(await prisma.user.count({ where: { name: 'written' } })).toBe(2)
    })
})
