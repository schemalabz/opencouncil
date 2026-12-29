import "server-only";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/db/prisma";

const UNIQUE_CONFLICT = "P2002";
const SERIALIZATION_FAILURE = "P2034";

const codeOf = (error: unknown) => (error as { code?: string }).code;

/**
 * Prisma gives P2034 for a conflict that Postgres reports in a query. Postgres
 * often reports it at COMMIT, and Prisma 7 throws that one as the error of the
 * driver adapter, which has no code.
 */
function isSerializationFailure(error: unknown): boolean {
    const cause = (error as { cause?: { kind?: string } }).cause;
    return codeOf(error) === SERIALIZATION_FAILURE || cause?.kind === "TransactionWriteConflict";
}

/**
 * Run `work` in a serializable transaction, so a check and the write that
 * depends on it cannot interleave with a concurrent run: the loser fails
 * with a serialization failure, and one retry then sees the winner's rows. A partial unique
 * index is the backstop of each caller; a P2002 from it, on either attempt,
 * is the same answer, and `onUniqueConflict` says what that answer is. It
 * runs outside the failed transaction, so it can read what the winner wrote.
 */
export async function serializableOnce<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    onUniqueConflict: () => T | Promise<T>,
): Promise<T> {
    const attempt = () => prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    try {
        return await attempt();
    } catch (error) {
        if (codeOf(error) === UNIQUE_CONFLICT) return onUniqueConflict();
        if (!isSerializationFailure(error)) throw error;
    }
    try {
        return await attempt();
    } catch (error) {
        if (codeOf(error) === UNIQUE_CONFLICT) return onUniqueConflict();
        throw error;
    }
}
