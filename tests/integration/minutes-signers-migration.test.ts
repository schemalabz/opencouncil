/** @jest-environment node */
import fs from 'fs'
import path from 'path'
import prisma from '@/lib/db/prisma'
import { resetDatabase } from '../helpers/test-db'
import { splitSqlStatements } from '../helpers/sql'
import { createAdministrativeBody, createCity } from '../helpers/factories'

const MIGRATION = path.join(__dirname, '../../prisma/migrations/20261223120000_add_body_secretary_name/migration.sql')
const SIGNATURES = { type: 'signatures' }

/**
 * The migration of #1050 adds the signature block to the stored templates of
 * minutes. The statement is data, written by hand, so the test replays it.
 */
async function addSignatureBlocks() {
    const statements = splitSqlStatements(fs.readFileSync(MIGRATION, 'utf8'))
        .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
        .filter((s) => /^UPDATE "DocumentTemplate"/.test(s))
    if (statements.length !== 1) throw new Error('The migration must update DocumentTemplate exactly once')
    await prisma.$executeRawUnsafe(statements[0])
}

const template = (name: string, types: string[]) =>
    prisma.documentTemplate.create({ data: { name, layout: 'plain', blocks: types.map(type => ({ type })) } })
const blocksOf = async (id: string) => (await prisma.documentTemplate.findUniqueOrThrow({ where: { id } })).blocks

describe('the migration that adds the signature block to the stored templates (#1050)', () => {
    beforeEach(async () => {
        await resetDatabase(prisma)
        // `resetDatabase` clears the sends with the bodies. A template belongs to no city, so it stays.
        await prisma.documentTemplate.deleteMany()
    })

    it('adds the block to the templates of minutes only, one time', async () => {
        await createCity({ id: 'testcity' })
        const body = await createAdministrativeBody('testcity', { name: 'Council' })
        const otherBody = await createAdministrativeBody('testcity', { name: 'Committee', type: 'committee' })

        const withSubjects = await template('minutes with subjects', ['rollCall', 'subjects', 'epilogue'])
        const alreadySigned = await template('minutes with the block', ['subjects', 'signatures', 'epilogue'])
        const carriedByMinutes = await template('minutes with no subjects', ['rollCall'])
        const transcriptOnly = await template('transcript', ['transcript'])
        // The block prints the stored name of the secretary, and a transcript has other readers.
        const carriedByBoth = await template('shared by both kinds', ['subjects'])
        const carriedByTranscript = await template('transcript with subjects', ['subjects', 'transcript'])
        await prisma.documentSendSetting.createMany({
            data: [
                { administrativeBodyId: body.id, kind: 'minutes', templateId: carriedByMinutes.id },
                { administrativeBodyId: body.id, kind: 'transcript', templateId: carriedByBoth.id },
                { administrativeBodyId: otherBody.id, kind: 'minutes', templateId: carriedByBoth.id },
                { administrativeBodyId: otherBody.id, kind: 'transcript', templateId: carriedByTranscript.id },
            ],
        })

        const expected = async () => {
            expect(await blocksOf(withSubjects.id)).toEqual([{ type: 'rollCall' }, { type: 'subjects' }, { type: 'epilogue' }, SIGNATURES])
            expect(await blocksOf(alreadySigned.id)).toEqual([{ type: 'subjects' }, SIGNATURES, { type: 'epilogue' }])
            expect(await blocksOf(carriedByMinutes.id)).toEqual([{ type: 'rollCall' }, SIGNATURES])
            expect(await blocksOf(transcriptOnly.id)).toEqual([{ type: 'transcript' }])
            expect(await blocksOf(carriedByBoth.id)).toEqual([{ type: 'subjects' }])
            expect(await blocksOf(carriedByTranscript.id)).toEqual([{ type: 'subjects' }, { type: 'transcript' }])
        }

        await addSignatureBlocks()
        await expected()
        // A second run changes nothing.
        await addSignatureBlocks()
        await expected()
    })
})
