import { PrismaClient } from '@prisma/client'
import { withErrorsWithoutArguments } from '@opencouncil/ui/lib/prisma-errors'

/**
 * The PrismaClient of the app. The test setup builds its client here too, so
 * the tests run with the same logging and the same errors. Its errors hold no
 * arguments of the call: see withErrorsWithoutArguments.
 */
export function createPrismaClient(datasourceUrl: string | undefined): PrismaClient {
    return withErrorsWithoutArguments(
        new PrismaClient({
            datasourceUrl,
            log: [{ emit: 'event', level: 'error' }, { emit: 'stdout', level: 'warn' }],
        }),
    )
}
