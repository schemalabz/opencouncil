import { PrismaClient } from '@prisma/client'
import { prismaPg, TRANSACTION_OPTIONS } from '@opencouncil/db/adapter'
import { withErrorsWithoutArguments } from '@opencouncil/ui/lib/prisma-errors'

/**
 * The PrismaClient of the app. The scripts and the test setup build their clients
 * here too, so they run with the same limits, logging and errors. Its errors hold no
 * arguments of the call: see withErrorsWithoutArguments.
 */
export function createPrismaClient(datasourceUrl: string | undefined): PrismaClient {
    return withErrorsWithoutArguments(
        new PrismaClient({
            adapter: prismaPg(datasourceUrl),
            transactionOptions: TRANSACTION_OPTIONS,
            log: [{ emit: 'event', level: 'error' }, { emit: 'stdout', level: 'warn' }],
        }),
    )
}
