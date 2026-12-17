import 'server-only';
import { createHash } from 'node:crypto';
import { env } from '@/env.mjs';
import {
    findPendingRetirement, listRetirementCandidates, retireArchivedReferences,
    type MeetingCursor, type RetirementTarget,
} from './db/muxRetention';
import { revalidateMeeting } from './cache';
import { retentionCutoff } from './meetingRetention';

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
        const pending = await findPendingRetirement(playback, tokenHash);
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

export async function retireMeetingAsset(target: RetirementTarget, cutoff: Date, dryRun: boolean) {
    const playback = target.muxPlaybackId;
    if (!validId(playback) || !env.MUX_TOKEN_ID) throw new Error('Missing or invalid Mux identifier');
    const tokenHash = createHash('sha256').update(env.MUX_TOKEN_ID).digest('hex');
    const { assetId, ids, missing } = await resolveAsset(playback, tokenHash);

    const cleared = await retireArchivedReferences(
        target, cutoff, dryRun, { assetId, ids, tokenHash, missing },
        async () => { await mux('assets/' + assetId, 'DELETE'); },
    );
    for (const ref of cleared) revalidateMeeting(ref.cityId, ref.id);
    return cleared;
}

export async function cleanMeetingAssets(now: Date, dryRun = true, cursor?: MeetingCursor) {
    const cutoff = retentionCutoff(now);
    const deadline = Date.now() + 20000;
    const rows = await listRetirementCandidates(cutoff, cursor, batchSize + 1);
    const retired = new Set<string>();
    let checked = 0, cleared = 0, failed = 0;
    let next: MeetingCursor | null = null;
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
