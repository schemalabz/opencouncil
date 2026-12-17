import 'server-only';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { env } from '@/env.mjs';
import prisma from './db/prisma';
import { lockKey } from './db/advisoryLock';
import { revalidateMeeting } from './cache';
import { retentionCutoff } from './meetingRetention';

type Cursor = { cityId: string; id: string };
type Target = Cursor & { muxPlaybackId: string };
const batchSize = 10;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id);

async function mux(path: string, method = 'GET') {
    const { MUX_TOKEN_ID, MUX_TOKEN_SECRET } = env;
    if (!MUX_TOKEN_ID || !MUX_TOKEN_SECRET) throw new Error('Missing Mux credentials');
    const auth = Buffer.from(MUX_TOKEN_ID + ':' + MUX_TOKEN_SECRET).toString('base64');
    const response = await fetch('https://api.mux.com/video/v1/' + path, {
        method, headers: { Authorization: 'Basic ' + auth },
        cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw new Error('Mux returned ' + response.status);
    if (method === 'DELETE') return;
    const { data } = await response.json();
    if (!data) throw new Error('Malformed Mux response');
    return data;
}

// A missing playback ID alone is ambiguous. Recovery requires a mapping
// verified before DELETE, the same token ID, and a missing asset by its own ID.
async function resolveAsset(playback: string, tokenHash: string) {
    const lookup = await mux('playback-ids/' + playback);
    if (lookup === null) {
        const pending = await prisma.muxRetirement.findFirst({
            where: { tokenHash, playbackIds: { has: playback } },
        });
        if (!pending || !validId(pending.assetId) || !pending.playbackIds.every(validId) ||
            await mux('assets/' + pending.assetId) !== null) {
            throw new Error('Unconfirmed missing Mux playback ID');
        }
        return { assetId: pending.assetId, ids: pending.playbackIds, missing: true };
    }

    const assetId = lookup?.object?.id;
    if (!validId(assetId) || lookup.id !== playback || lookup.object.type !== 'asset') {
        throw new Error('Expected a Mux asset');
    }
    const asset = await mux('assets/' + assetId);
    const ids: string[] = asset?.playback_ids?.map((item: { id: string }) => item.id);
    if (asset?.id !== assetId || !ids?.includes(playback) || !ids.every(validId)) {
        throw new Error('Playback mismatch');
    }
    return { assetId, ids, missing: false };
}

export async function retireMeetingAsset(target: Target, cutoff: Date, dryRun: boolean) {
    const playback = target.muxPlaybackId;
    if (!validId(playback) || !env.MUX_TOKEN_ID) throw new Error('Missing or invalid Mux identifier');
    const tokenHash = createHash('sha256').update(env.MUX_TOKEN_ID).digest('hex');
    const { assetId, ids, missing } = await resolveAsset(playback, tokenHash);

    // Commit the verified mapping before touching Mux. Reacquire the lock and
    // check every reference again because a rerun or an edit can win the gap.
    const attempt = (prepare: boolean) => prisma.$transaction(async tx => {
        await lockKey(tx, 'mux:' + assetId);
        const refs = await tx.$queryRaw<(Target & { dateTime: Date })[]>`
            SELECT "cityId", "id", "muxPlaybackId", "dateTime" FROM "CouncilMeeting"
            WHERE "muxPlaybackId" IN (${Prisma.join(ids)})
            ORDER BY "cityId", "id" FOR UPDATE`;
        const archived = refs.filter(ref => ref.dateTime < cutoff);
        const current = archived.some(ref => ref.cityId === target.cityId &&
            ref.id === target.id && ref.muxPlaybackId === playback);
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
            await mux('assets/' + assetId, 'DELETE');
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

    const cleared = await attempt(true) ?? await attempt(false) ?? [];
    for (const ref of cleared) revalidateMeeting(ref.cityId, ref.id);
    return cleared;
}

export async function cleanMeetingAssets(now: Date, dryRun = true, cursor?: Cursor) {
    const cutoff = retentionCutoff(now);
    const deadline = Date.now() + 20000;
    const rows = await prisma.councilMeeting.findMany({
        where: {
            dateTime: { lt: cutoff }, muxPlaybackId: { not: null },
            ...(cursor && { OR: [
                { cityId: { gt: cursor.cityId } },
                { cityId: cursor.cityId, id: { gt: cursor.id } },
            ] }),
        },
        select: { cityId: true, id: true, muxPlaybackId: true },
        orderBy: [{ cityId: 'asc' }, { id: 'asc' }],
        take: batchSize + 1,
    });
    const retired = new Set<string>();
    let checked = 0, cleared = 0, failed = 0;
    let next: Cursor | null = null;
    for (const { cityId, id, muxPlaybackId } of rows) {
        if (checked === batchSize || (checked && Date.now() >= deadline)) break;
        checked++;
        next = { cityId, id };
        try {
            if (!muxPlaybackId) throw new Error('Empty playback ID');
            if (retired.has(muxPlaybackId)) continue;
            const removed = await retireMeetingAsset({ cityId, id, muxPlaybackId }, cutoff, dryRun);
            for (const ref of removed) retired.add(ref.muxPlaybackId);
            cleared += removed.length;
        } catch (error) {
            failed++;
            console.error('Meeting Mux cleanup failed', cityId, id, error);
        }
    }
    return { checked, cleared, failed, next: checked < rows.length ? next : null };
}
