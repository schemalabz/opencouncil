import "server-only";
import type { Prisma } from "@prisma/client";
import prisma from "./prisma";
import { lockKey } from "./advisoryLock";
import { PENDING_GRANT_MS } from "@/lib/auth/rights";

/**
 * The life of a grant row (#875): a row waits as a pending invite until the
 * person signs in for the first time, and an invite that waits longer than
 * PENDING_GRANT_DAYS expires. src/lib/db/grants.ts gives and renews the rows;
 * the sign-in takes them up here.
 */

/** The database a lifecycle read runs on: the client, or the transaction of a caller. */
type Db = Pick<Prisma.TransactionClient, 'user' | 'administers'>;

/** The oldest creation a pending row may have and still count: before that, it expired. */
export const pendingSince = (now = new Date()): Date => new Date(now.getTime() - PENDING_GRANT_MS);

/**
 * The rows that count against the cap of a scope: the accepted ones, and
 * the invites still open. An admin cannot fan invites out past the cap by
 * leaving them pending; an expired invite frees its place.
 */
export const countedGrantWhere = (now = new Date()): Prisma.AdministersWhereInput => ({
    revokedAt: null,
    OR: [{ acceptedAt: { not: null } }, { createdAt: { gte: pendingSince(now) } }],
});

/**
 * The lock of an account's grants. A write that decides `acceptedAt` from the
 * account (acceptedAtFor) holds it, and so does the sign-in that takes the
 * pending rows up. Without it, an invite that reads the account just before
 * the first sign-in writes a pending row after the sign-in took the rows up,
 * and the person is signed in without the role.
 *
 * Take it after the lock of a scope, never before: the order keeps two
 * transactions from waiting on each other.
 */
export async function lockAccountGrants(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await lockKey(tx, `grant-account:${userId}`);
}

/**
 * Whether a new grant to the account takes effect at once: the account has
 * signed in at least once (a magic link sets `emailVerified`, Google leaves
 * an `Account`, the dev quick-login a `Session`), or it is a machine
 * account, which never signs in and gets its rights from a superadmin. A
 * grant to any other account waits as a pending invite until the first
 * sign-in.
 */
export async function acceptsGrantsAtOnce(db: Db, userId: string): Promise<boolean> {
    const user = await db.user.findUnique({
        where: { id: userId },
        select: { isMachine: true, emailVerified: true, _count: { select: { accounts: true, sessions: true } } },
    });
    if (!user) return false;
    return user.isMachine || user.emailVerified !== null || user._count.accounts > 0 || user._count.sessions > 0;
}

/**
 * The `acceptedAt` of a new grant: now for an account that takes it at once,
 * else a pending invite. Call it inside a transaction that holds
 * lockAccountGrants for the account.
 */
export async function acceptedAtFor(db: Db, userId: string, now = new Date()): Promise<Date | null> {
    return (await acceptsGrantsAtOnce(db, userId)) ? now : null;
}

/**
 * The first sign-in takes the pending invites of the account up: every
 * pending row younger than PENDING_GRANT_DAYS is accepted at once. An older
 * one stays pending, and the Team page shows it as expired with a resend.
 * Called from the signIn event of Auth.js and from the dev quick-login.
 */
export async function acceptPendingGrants(userId: string, now = new Date()): Promise<number> {
    return prisma.$transaction(async (tx) => {
        await lockAccountGrants(tx, userId);
        const { count } = await tx.administers.updateMany({
            where: { userId, acceptedAt: null, revokedAt: null, createdAt: { gte: pendingSince(now) } },
            data: { acceptedAt: now },
        });
        return count;
    });
}
