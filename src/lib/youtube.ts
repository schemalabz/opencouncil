import { env } from '@/env.mjs';
import { parseChannelRef } from '@/lib/utils/youtube';
import { cacheGetJSON, cacheSetJSON } from '@/lib/cache/valkey';

/**
 * Minimal YouTube Data API v3 client used by the poll-livestreams cron to locate
 * a meeting's livestream on an administrative body's channel.
 *
 * Quota notes (default 10k units/day): channels.list / playlistItems.list /
 * videos.list = 1 unit each. Channel-id resolution is
 * cached long-term (ids are stable) and the recent videos listing is cached
 * briefly so multiple meetings sharing a channel cost a single lookup per run.
 */

const API_BASE = 'https://www.googleapis.com/youtube/v3';

// Channel ids never change → cache aggressively. Recent-videos is volatile → short TTL.
const CHANNEL_ID_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const CHANNEL_VIDEOS_TTL_SECONDS = 5 * 60; // 5 minutes
// Must stay ≤ 50: both playlistItems.list (maxResults) and videos.list (comma-separated
// ids) cap at 50 per request, and listRecentChannelVideos issues one call to each — a
// larger value would 400 or silently drop tail videos.
const MAX_RECENT_VIDEOS = 15;

export interface YouTubeVideo {
    videoId: string;
    title: string;
    publishedAt: string;
    description?: string;
    /**
     * When the recording begins: the start of the broadcast for a livestream, the
     * publish time for an upload. Optional because a cache entry written before the
     * field existed lacks it.
     */
    startedAt?: string;
    broadcastStartedAt?: string;
    broadcastEndedAt?: string;
    /** Length in seconds, or undefined when YouTube reports none. */
    durationSec?: number;
}

function requireApiKey(): string {
    if (!env.YOUTUBE_API_KEY) {
        throw new Error('YOUTUBE_API_KEY is not configured');
    }
    return env.YOUTUBE_API_KEY;
}

async function ytFetch<T>(path: string, params: Record<string, string>): Promise<T> {
    const url = new URL(`${API_BASE}/${path}`);
    url.search = new URLSearchParams({ ...params, key: requireApiKey() }).toString();

    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`YouTube API ${path} failed: ${response.status} ${response.statusText} ${text.slice(0, 300)}`);
    }
    return (await response.json()) as T;
}

interface ChannelListResponse {
    items?: Array<{ id: string }>;
}

interface ChannelContentDetailsResponse {
    items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
}

interface PlaylistItemsResponse {
    items?: Array<{ contentDetails?: { videoId?: string } }>;
}

interface VideosListResponse {
    items?: Array<{
        id?: string;
        snippet?: {
            title?: string;
            publishedAt?: string;
            description?: string;
            // "none" for a finished/regular upload, "live" while broadcasting,
            // "upcoming" for a scheduled premiere/stream that hasn't started.
            liveBroadcastContent?: string;
        };
        contentDetails?: {
            // ISO 8601, e.g. "PT2H14M7S".
            duration?: string;
        };
        // Present only for videos that are (or were) live broadcasts.
        liveStreamingDetails?: {
            scheduledStartTime?: string;
            actualStartTime?: string;
            actualEndTime?: string;
        };
    }>;
}

/**
 * Resolves a stored channel URL (handle, /channel/UC…, or /user) to a
 * canonical channel id. Cached in Valkey keyed by the input URL. Returns null when
 * the channel can't be resolved.
 */
export async function resolveChannelId(channelUrl: string): Promise<string | null> {
    const ref = parseChannelRef(channelUrl);
    if (!ref) return null;

    // A canonical id needs no API call.
    if (ref.kind === 'id') return ref.value;

    const cacheKey = `oc:youtube:channel-id:${channelUrl.trim()}`;
    const cached = await cacheGetJSON<string>(cacheKey);
    if (cached) return cached;

    let channelId: string | null = null;

    if (ref.kind === 'handle') {
        const data = await ytFetch<ChannelListResponse>('channels', {
            part: 'id',
            forHandle: `@${ref.value}`,
        });
        channelId = data.items?.[0]?.id ?? null;
    } else {
        const data = await ytFetch<ChannelListResponse>('channels', {
            part: 'id',
            forUsername: ref.value,
        });
        channelId = data.items?.[0]?.id ?? null;
    }

    if (channelId) {
        await cacheSetJSON(cacheKey, channelId, CHANNEL_ID_TTL_SECONDS);
    }
    return channelId;
}

/**
 * A channel's auto-generated "uploads" playlist id. For every standard channel it
 * is the channel id with the "UC" prefix swapped for "UU"; only non-standard ids
 * need a channels.list lookup.
 */
async function resolveUploadsPlaylistId(channelId: string): Promise<string | null> {
    if (channelId.startsWith('UC')) return `UU${channelId.slice(2)}`;

    const data = await ytFetch<ChannelContentDetailsResponse>('channels', {
        part: 'contentDetails',
        id: channelId,
    });
    return data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads ?? null;
}

/** Seconds in an ISO 8601 duration such as "PT2H14M7S" or "P1DT2H", or undefined. */
export function parseIsoDurationSeconds(duration: string | undefined): number | undefined {
    const match = duration?.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
    if (!match) return undefined;
    const [, days, hours, minutes, seconds] = match.map(n => Number(n ?? 0));
    return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

/**
 * True for a scheduled ("upcoming") or in-progress ("live") broadcast — a stream
 * that has no complete recording to transcribe yet. A finished stream reports
 * liveBroadcastContent "none" and carries an actualEndTime, so it passes.
 */
function isUnfinishedStream(video: NonNullable<VideosListResponse['items']>[number]): boolean {
    const state = video.snippet?.liveBroadcastContent;
    if (state === 'live' || state === 'upcoming') return true;

    // Defensive: a broadcast that has started (or is only scheduled) but not ended
    // is still in progress, even if liveBroadcastContent momentarily lags.
    const details = video.liveStreamingDetails;
    if (details && (details.actualStartTime || details.scheduledStartTime) && !details.actualEndTime) {
        return true;
    }
    return false;
}

/**
 * Lists the channel's most recent *finished* videos (newest first), briefly cached
 * in Valkey.
 *
 * Reads the channel's uploads playlist via playlistItems.list rather than
 * search.list. search.list queries YouTube's search index, which lags by
 * minutes-to-hours, is unreliable for just-finished livestreams, and (observed
 * on our key) intermittently 403s — so a council stream that ended within a
 * meeting's polling window could be missed entirely. The uploads playlist is the
 * channel's direct upload log: immediate, reliable, and far cheaper (1 unit vs 100).
 *
 * A videos.list call then supplies each video's authoritative live status, so
 * scheduled ("upcoming") and in-progress ("live") streams are excluded — they have
 * no complete recording, and matching one would transcribe a partial video.
 */
export async function listRecentChannelVideos(channelId: string, { fresh = false } = {}): Promise<YouTubeVideo[]> {
    const cacheKey = `oc:youtube:channel-videos:${channelId}`;
    if (!fresh) {
        const cached = await cacheGetJSON<YouTubeVideo[]>(cacheKey);
        if (cached) return cached;
    }

    const uploadsPlaylistId = await resolveUploadsPlaylistId(channelId);
    if (!uploadsPlaylistId) return [];

    const playlist = await ytFetch<PlaylistItemsResponse>('playlistItems', {
        part: 'contentDetails',
        playlistId: uploadsPlaylistId,
        maxResults: String(MAX_RECENT_VIDEOS),
    });

    // Newest-first video ids from the uploads playlist.
    const orderedIds = (playlist.items ?? [])
        .map(item => item.contentDetails?.videoId)
        .filter((id): id is string => Boolean(id));

    if (orderedIds.length === 0) return [];

    // One videos.list call (≤50 ids) for titles, durations and authoritative live
    // status. Extra parts do not raise the cost of 1 unit.
    const details = await ytFetch<VideosListResponse>('videos', {
        part: 'snippet,liveStreamingDetails,contentDetails',
        id: orderedIds.join(','),
    });

    const byId = new Map((details.items ?? []).map(v => [v.id, v] as const));

    const videos: YouTubeVideo[] = orderedIds
        .map(id => byId.get(id))
        .filter((v): v is NonNullable<typeof v> => Boolean(v))
        .filter(v => !isUnfinishedStream(v))
        .map(v => ({
            videoId: v.id!,
            title: v.snippet?.title ?? '',
            publishedAt: v.snippet?.publishedAt ?? '',
            description: v.snippet?.description,
            startedAt: v.liveStreamingDetails?.actualStartTime ?? v.snippet?.publishedAt,
            broadcastStartedAt: v.liveStreamingDetails?.actualStartTime,
            broadcastEndedAt: v.liveStreamingDetails?.actualEndTime,
            // YouTube gives a live stream the length P0D, and can keep it while a
            // finished stream is processed. A length of zero is no length.
            durationSec: parseIsoDurationSeconds(v.contentDetails?.duration) || undefined,
        }));

    await cacheSetJSON(cacheKey, videos, CHANNEL_VIDEOS_TTL_SECONDS);
    return videos;
}

/** Search only when a finished broadcast is about to be transcribed. */
export async function listLiveChannelStreams(channelId: string): Promise<YouTubeVideo[]> {
    const search = await ytFetch<{ items?: { id?: { videoId?: string } }[] }>('search', {
        part: 'snippet',
        type: 'video',
        eventType: 'live',
        channelId,
        maxResults: '50',
    });
    const ids = (search.items ?? []).flatMap(item => item.id?.videoId ? [item.id.videoId] : []);
    if (ids.length === 0) return [];

    // Search can change while we fetch details. Keep actual end times so a
    // restart that just ended still counts even before it appears in uploads.
    const details = await ytFetch<VideosListResponse>('videos', {
        part: 'snippet,liveStreamingDetails,contentDetails', id: ids.join(','),
    });
    return (details.items ?? []).flatMap(video => video.id && video.liveStreamingDetails?.actualStartTime ? [{
        videoId: video.id,
        title: video.snippet?.title ?? '',
        publishedAt: video.snippet?.publishedAt ?? '',
        startedAt: video.liveStreamingDetails.actualStartTime,
        durationSec: parseIsoDurationSeconds(video.contentDetails?.duration) || undefined,
        broadcastStartedAt: video.liveStreamingDetails.actualStartTime,
        broadcastEndedAt: video.liveStreamingDetails.actualEndTime,
    }] : []);
}

/** Canonical watch URL for a video id. */
export function watchUrl(videoId: string): string {
    return `https://www.youtube.com/watch?v=${videoId}`;
}
