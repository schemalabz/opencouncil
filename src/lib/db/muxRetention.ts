import 'server-only';
import { Prisma } from '@prisma/client';
import { lockKey } from './advisoryLock';
import prisma from './prisma';

export type MeetingCursor = { cityId: string; id: string };
export type RetirementTarget = MeetingCursor & { muxPlaybackId: string };

export function findPendingRetirement(playback: string, tokenHash: string) {
    return prisma.muxRetirement.findFirst({
        where: { tokenHash, playbackIds: { has: playback } },
    });
}

export function listRetirementCandidates(cutoff: Date, cursor: MeetingCursor | undefined, take: number) {
    return prisma.councilMeeting.findMany({
        where: {
            dateTime: { lt: cutoff }, muxPlaybackId: { not: null },
            ...(cursor && { OR: [
                { cityId: { gt: cursor.cityId } },
                { cityId: cursor.cityId, id: { gt: cursor.id } },
            ] }),
        },
        select: { cityId: true, id: true, muxPlaybackId: true },
        orderBy: [{ cityId: 'asc' }, { id: 'asc' }],
        take,
    });
}

export async function retireArchivedReferences(
    target: RetirementTarget, cutoff: Date, dryRun: boolean,
    asset: { assetId: string; ids: string[]; tokenHash: string; missing: boolean },
    deleteAsset: () => Promise<void>,
) {
    const { assetId, ids, tokenHash, missing } = asset;
    // Commit the verified mapping before touching Mux. Reacquire the lock and
    // check every reference again because a rerun or an edit can win the gap.
    const attempt = (prepare: boolean) => prisma.$transaction(async tx => {
        await lockKey(tx, 'mux:' + assetId);
        const refs = await tx.$queryRaw<(RetirementTarget & { dateTime: Date })[]>`
            SELECT "cityId", "id", "muxPlaybackId", "dateTime" FROM "CouncilMeeting"
            WHERE "muxPlaybackId" IN (${Prisma.join(ids)})
            ORDER BY "cityId", "id" FOR UPDATE`;
        const archived = refs.filter(ref => ref.dateTime < cutoff);
        const current = archived.some(ref => ref.cityId === target.cityId &&
            ref.id === target.id && ref.muxPlaybackId === target.muxPlaybackId);
        if (!current) return [];

        const highlights = await tx.highlight.count({ where: { muxPlaybackId: { in: ids } } });
        if (dryRun) return [];
        if (!missing && !highlights && archived.length === refs.length) {
            if (prepare) {
                await tx.muxRetirement.upsert({
                    where: { assetId },
                    create: { assetId, playbackIds: ids, tokenHash },
                    update: { playbackIds: ids, tokenHash },
                });
                return null;
            }
            await deleteAsset();
        }
        // Preserve shared assets and clear only the archived references.
        await tx.councilMeeting.updateMany({
            where: { dateTime: { lt: cutoff }, OR: archived.map(({ cityId, id, muxPlaybackId }) =>
                ({ cityId, id, muxPlaybackId })) },
            data: { muxPlaybackId: null },
        });
        await tx.muxRetirement.deleteMany({ where: { assetId, tokenHash } });
        return archived;
    }, { timeout: 15000 });

    return await attempt(true) ?? await attempt(false) ?? [];
}
