import * as z from 'zod';
import prisma from "../db/prisma";
import { pipelineRunsUnattended, unattendedMeetingWhere } from '@/lib/utils/youthCouncil';
import { env } from "@/env.mjs";
import { aiChat } from "../ai";
import { jsonSchemaOf } from "@/lib/promptJsonSchema";
import { resolveChannelId, listRecentChannelVideos, listLiveChannelStreams, watchUrl, type YouTubeVideo } from "../youtube";
import { parseVideoId } from "@/lib/utils/youtube";
import { getRecentTranscribeFailureErrors } from "@/lib/db/tasksInternal";
import { cacheDelete, cacheHas, cacheIncrWindow, cacheSetJSON } from "../cache/valkey";
import { claimAlertWindow } from "../cache/alertWindow";
import { requestTranscribeInternal } from "./transcribeInternal";
import { sendLivestreamMatchedAlert, sendLivestreamMatcherFailingAlert, sendLivestreamMultipleMeetingsAlert, sendLivestreamRestartAlert, sendLivestreamRetriesExhaustedAlert, type LivestreamMatcherFailure } from "../discord";
import type { MeetingKind } from "@prisma/client";
import { meetingLabelInCity } from "@/lib/meetingName";
import { PUBLIC_RECORDING_WHERE, TAKES_PLACE_WHERE } from "@/lib/meetingLifecycleRules";
import { CUSTOMER_CITY_WHERE } from "@/lib/cityStatus";

/** ±12h around a meeting's scheduled time — the window in which its livestream appears. */
const WINDOW_MS = 12 * 60 * 60 * 1000;
/** Only auto-trigger transcription at/above this match confidence; below → treat as no match. */
const MATCH_CONFIDENCE_THRESHOLD = 0.8;
/** Safety cap on transcriptions triggered per cron invocation. */
const MAX_TRANSCRIBES_PER_RUN = 10;
/** TTL for every "already alerted about this" dedup marker. */
const ALERT_DEDUP_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
/**
 * Automatic attempts allowed per meeting on the same video before we stop and ask for a human.
 * Measured against production history: a budget of 5 covers 93% of the meetings that ever recovered
 * after a failure, and the rest needed a code fix rather than another attempt. Deliberately counts
 * only — permanence is never inferred from the error text, because 15 of the 17 meetings that hit
 * three byte-identical failures in a row went on to succeed.
 */
const MAX_AUTO_TRANSCRIBE_ATTEMPTS = 5;
/** Truncation for failure text carried into the give-up alert, matching pollDecisions. */
const ERROR_PREVIEW_LENGTH = 200;
/** Transcribe statuses that mean "already handled" — anything but a failed attempt. */
const TRANSCRIBE_ACTIVE_STATUSES = new Set(["pending", "processing", "running", "succeeded"]);
/**
 * A shorter video is a stream that broke off at its start. Matched, it would be transcribed in
 * place of the restart, which is still live and not listed yet, and the meeting would count as
 * done. Kept low because some committee meetings last only two minutes (Sparta, Xylokastro).
 */
const MIN_RECORDING_SECONDS = 60;
const RESTART_WINDOW_MS = 15 * 60 * 1000;
/**
 * Consecutive polls of one meeting in which the listing or the matcher failed, before an admin
 * alert: 45 minutes from the first failure at the cron's 15-minute interval. One failure is
 * usually a passing API error that the next tick clears.
 */
const MATCHER_FAILURE_ALERT_THRESHOLD = 4;
/** A meeting is a candidate for at most the ±12h window, so its failure count need not outlive it. */
const MATCHER_FAILURE_WINDOW_MS = 2 * WINDOW_MS;
/** The matcher's model. A classification of a short list does not need a larger one. */
const MATCH_MODEL = "claude-sonnet-5-5";

function meetingKey(cityId: string, meetingId: string): string {
    return `${cityId}:${meetingId}`;
}

type Broadcast = YouTubeVideo;

function restartGroup(match: Broadcast, streams: Broadcast[]): Broadcast[] {
    const group = new Map([[match.videoId, match]]);
    const startsSoonAfter = (before: Broadcast, after: Broadcast) => {
        const gap = Date.parse(after.broadcastStartedAt ?? '') - Date.parse(before.broadcastEndedAt ?? '');
        return gap >= 0 && gap <= RESTART_WINDOW_MS;
    };
    // Follow the chain in both directions in case the matcher picked a later part.
    for (const stream of group.values()) {
        for (const candidate of streams) {
            if (!group.has(candidate.videoId) &&
                (startsSoonAfter(stream, candidate) || startsSoonAfter(candidate, stream))) {
                group.set(candidate.videoId, candidate);
            }
        }
    }
    return [...group.values()].sort((a, b) =>
        Date.parse(a.broadcastStartedAt ?? '') - Date.parse(b.broadcastStartedAt ?? ''));
}

/**
 * The matcher's answer. `multiple_meetings` is a deliberate refusal: the best candidate
 * appears to cover more than one council meeting (e.g. a combined λογοδοσία + τακτική
 * συνεδρίαση stream), which we never auto-match. Every field is required, so a missing
 * video id comes back as null.
 */
const matchDecisionSchema = z.strictObject({
    decision: z.enum(['match', 'no_match', 'multiple_meetings']),
    videoId: z.string().nullable(),
    // A refinement, not .min/.max: the JSON Schema leaves a refinement out. Structured
    // outputs do not take number bounds: the SDK's own transform moves them into the description.
    confidence: z.number().refine(n => n >= 0 && n <= 1, 'confidence must be from 0 to 1'),
    reasoning: z.string(),
});

const MATCH_DECISION_JSON_SCHEMA = jsonSchemaOf(matchDecisionSchema);

export type LivestreamMatchDecision =
    Omit<z.infer<typeof matchDecisionSchema>, 'videoId'> & { videoId?: string };

const MATCH_SYSTEM_PROMPT = `You match a Greek municipal council meeting to its livestream video on the body's official YouTube channel.

You are given one meeting (title, scheduled date/time, administrative body, agenda subjects) and a list of recent videos from the channel (id, title, publish date, start time, length in minutes). Every video started within ${WINDOW_MS / 3_600_000} hours of the meeting.

Decide which single video IS the recording/livestream of THIS specific meeting.

Rules:
- "match": exactly one video clearly corresponds to this meeting (title and date align). Set videoId and a confidence from 0 to 1 that reflects certainty.
- "no_match": no video corresponds to this meeting (it may not be uploaded yet). Use this when unsure rather than guessing. Set videoId to null.
- "multiple_meetings": the best-matching video appears to cover MORE THAN ONE council meeting in a single stream (e.g. a "Λογοδοσία" special session combined with a "Τακτική Συνεδρίαση", or two numbered sessions in one title). Do NOT pick such a video as a match — these are handled manually. Set videoId to the offending video and explain.
- Greek council titles often include a session number and a date (e.g. "21η Τακτική Συνεδρίαση 10/06/2026"). Use the title, the start time and the length to judge alignment.
- When a matched recording is supplied for comparison, evaluate only the candidate video. It may be another part or false start of that same meeting. A different body, session number, or meeting kind is evidence of a different meeting, even if the broadcasts are close in time.
- Keep the reasoning to one or two sentences.`;

/**
 * The videos that can be the recording of a meeting at meetingTime: started within the
 * ±12h window around it, and not too short to be a meeting. Each one left out is one
 * the matcher need not read, and with none left the matcher is not called at all.
 *
 * A video with no length (a cache entry from before the field existed) passes the
 * length check, so that a gap in the data never hides a recording.
 */
export function plausibleRecordings(meetingTime: Date, videos: YouTubeVideo[]): YouTubeVideo[] {
    return videos.filter(video => {
        const startedAt = Date.parse(video.startedAt ?? video.publishedAt);
        if (Number.isFinite(startedAt) && Math.abs(startedAt - meetingTime.getTime()) > WINDOW_MS) return false;
        return video.durationSec === undefined || video.durationSec >= MIN_RECORDING_SECONDS;
    });
}

/**
 * Asks the LLM to match a meeting to one of the channel's recent videos.
 * Returns a structured decision, including the multi-meeting refusal case.
 */
export async function matchMeetingToVideo(
    meeting: {
        name: string;
        name_en: string;
        dateTime: Date;
        administrativeBodyName: string;
        subjectNames: string[];
        kind?: MeetingKind | null;
        urgent?: boolean;
        sessionNumber?: number | null;
    },
    videos: YouTubeVideo[],
    matchedRecording?: YouTubeVideo,
): Promise<LivestreamMatchDecision> {
    if (videos.length === 0) {
        return { decision: 'no_match', confidence: 1, reasoning: 'No video on the channel can be the recording of this meeting.' };
    }

    const userPrompt = JSON.stringify({
        meeting: {
            title: meeting.name,
            title_en: meeting.name_en,
            // The video title often says «21η Τακτική Συνεδρίαση»; the kind and
            // the number of the meeting help to match it.
            kind: meeting.kind ?? undefined,
            urgent: meeting.urgent || undefined,
            sessionNumber: meeting.sessionNumber ?? undefined,
            scheduledAt: meeting.dateTime.toISOString(),
            administrativeBody: meeting.administrativeBodyName,
            agendaSubjects: meeting.subjectNames.slice(0, 20),
        },
        ...(matchedRecording && { matchedRecording: {
            title: matchedRecording.title,
            startedAt: matchedRecording.broadcastStartedAt,
            endedAt: matchedRecording.broadcastEndedAt,
        } }),
        candidateVideos: videos.map(v => ({
            videoId: v.videoId,
            title: v.title,
            publishedAt: v.publishedAt,
            startedAt: v.startedAt,
            lengthMinutes: v.durationSec === undefined ? undefined : Math.round(v.durationSec / 60),
        })),
    }, null, 2);

    const { result } = await aiChat<unknown>(
        MATCH_SYSTEM_PROMPT,
        userPrompt,
        {
            model: MATCH_MODEL,
            maxTokens: 500,
            temperature: null,
            outputSchema: MATCH_DECISION_JSON_SCHEMA,
            // A short list of titles and dates needs no thinking. Sonnet 5.5 rejects
            // "disabled" with a 400. "between_tools" thinks only between tool calls, and
            // this call has no tools, so the model answers at once.
            thinking: { type: "between_tools" },
            effort: "low",
        },
    );

    const answer = matchDecisionSchema.safeParse(result);
    if (!answer.success) {
        throw new Error(`The matcher's answer does not fit its schema: ${z.prettifyError(answer.error)}`);
    }
    return { ...answer.data, videoId: answer.data.videoId ?? undefined };
}

export interface PollLivestreamsMeetingResult {
    cityId: string;
    meetingId: string;
    decision: LivestreamMatchDecision['decision'] | 'error';
    videoId?: string;
    confidence?: number;
    action: 'transcribe_triggered' | 'awaiting_restart_window' | 'restart_manual' | 'alerted_multiple' | 'alerted_multiple_skipped' | 'alerted_exhausted' | 'alerted_exhausted_skipped' | 'skipped' | 'dry_run' | 'error';
    restartVideoIds?: string[];
    error?: string;
}

export interface PollLivestreamsSummary {
    candidates: number;
    matched: number;
    multipleMeetings: number;
    exhausted: number;
    skipped: number;
    errors: number;
    dryRun: boolean;
    results: PollLivestreamsMeetingResult[];
}

/**
 * The distinct failure messages behind a meeting's exhausted retry budget, newest first.
 *
 * Scoped to the attempts the budget actually spent, so the alert explains the decision being
 * reported rather than the meeting's whole history. Fetched only when an alert is about to be posted.
 */
async function distinctFailureErrors(cityId: string, councilMeetingId: string): Promise<string[]> {
    const errors = await getRecentTranscribeFailureErrors(cityId, councilMeetingId, MAX_AUTO_TRANSCRIBE_ATTEMPTS);

    const distinct: string[] = [];
    for (const error of errors) {
        const text = error.trim().slice(0, ERROR_PREVIEW_LENGTH);
        if (text && !distinct.includes(text)) distinct.push(text);
    }
    return distinct;
}

function matcherFailuresKey(cityId: string, meetingId: string): string {
    return `oc:livestream:matcher-failures:${cityId}:${meetingId}`;
}

function matcherAlertKey(cityId: string, meetingId: string): string {
    return `oc:livestream:matcher-failing-alert:${cityId}:${meetingId}`;
}

/**
 * Keeps the count of consecutive polls of a meeting in which the listing or the matcher failed.
 * Returns the meeting for this run's alert on the first poll at or past the threshold that
 * claims the alert marker: a Valkey that missed the threshold poll delays the alert and does
 * not lose it. A poll in which the matcher answered deletes the count and the marker, so each
 * run of failures alerts once. Without Valkey nothing is counted and no alert is posted: the
 * error stays in the logs.
 */
async function recordMatcherOutcome(
    meeting: { cityId: string; cityName: string; meetingId: string; meetingName: string },
    failure: string | undefined,
): Promise<LivestreamMatcherFailure | undefined> {
    const countKey = matcherFailuresKey(meeting.cityId, meeting.meetingId);
    const alertKey = matcherAlertKey(meeting.cityId, meeting.meetingId);
    if (failure === undefined) {
        await Promise.all([cacheDelete(countKey), cacheDelete(alertKey)]);
        return undefined;
    }
    const count = await cacheIncrWindow(countKey, MATCHER_FAILURE_WINDOW_MS);
    if (count === 'unavailable' || count.count < MATCHER_FAILURE_ALERT_THRESHOLD) return undefined;
    if (!(await claimAlertWindow(alertKey, MATCHER_FAILURE_WINDOW_MS / 1000))) return undefined;
    return { ...meeting, failures: count.count, error: failure.slice(0, ERROR_PREVIEW_LENGTH) };
}

/**
 * Finds meetings whose livestream should now exist, matches each to a YouTube video
 * via the LLM, and triggers transcription for confident single-meeting matches.
 *
 * Candidate = processAgenda succeeded (or the body's pipeline runs unattended, #829), scheduled
 * within ±12h of now, in a supported city (a transcribe is a paid task) or of a body whose pipeline
 * runs unattended in any city (#829), the administrative body has a youtubeChannelUrl, and no
 * transcribe is succeeded or in flight (a failed-only meeting is retried, up to
 * MAX_AUTO_TRANSCRIBE_ATTEMPTS attempts on the same video).
 *
 * Called by the poll-livestreams cron. Pass { dryRun: true } to log decisions without
 * triggering transcription or posting alerts.
 */
export async function pollLivestreamsForRecentMeetings(
    options: { dryRun?: boolean } = {},
): Promise<PollLivestreamsSummary> {
    const dryRun = options.dryRun ?? false;
    const empty: PollLivestreamsSummary = {
        candidates: 0, matched: 0, multipleMeetings: 0, exhausted: 0, skipped: 0, errors: 0, dryRun, results: [],
    };

    if (!env.YOUTUBE_API_KEY) {
        console.log('[pollLivestreams] YOUTUBE_API_KEY not configured — skipping');
        return empty;
    }

    const now = new Date();
    const windowStart = new Date(now.getTime() - WINDOW_MS);
    const windowEnd = new Date(now.getTime() + WINDOW_MS);

    // Note: candidacy is NOT gated on `youtubeUrl: null`. requestTranscribeInternal writes
    // youtubeUrl before startTask, so a failed/never-started transcribe would otherwise leave
    // the meeting with a non-null youtubeUrl and permanently excluded. Instead we gate on the
    // transcribe task status below (retry on failed, skip on succeeded/in-flight).
    const meetings = await prisma.councilMeeting.findMany({
        where: {
            dateTime: { gte: windowStart, lte: windowEnd },
            administrativeBody: { youtubeChannelUrl: { not: null } },
            // A youth council runs its own meetings wherever its city stands
            // (#829), as the unattended pass does: a youth council of a pending
            // city has no other way to its recordings.
            AND: [{ OR: [{ city: CUSTOMER_CITY_WHERE }, unattendedMeetingWhere] }],
            // A postponed meeting in the window would take the stream of its
            // new meeting. A meeting by circulation has no stream.
            ...TAKES_PLACE_WHERE,
            ...PUBLIC_RECORDING_WHERE,
        },
        include: {
            administrativeBody: true,
            city: { select: { name: true, timezone: true } },
            subjects: { select: { name: true }, orderBy: { agendaItemIndex: 'asc' } },
        },
        orderBy: { dateTime: 'desc' },
        take: 50,
    });

    if (meetings.length === 0) return empty;

    // Batch-fetch processAgenda + transcribe task history for all candidates in one query.
    const meetingIds = meetings.map(m => m.id);
    const taskStatuses = await prisma.taskStatus.findMany({
        where: {
            councilMeetingId: { in: meetingIds },
            type: { in: ['processAgenda', 'transcribe'] },
        },
        select: { councilMeetingId: true, cityId: true, type: true, status: true },
    });

    const processAgendaSucceeded = new Set<string>();
    const transcribeActive = new Set<string>();
    const transcribeFailures = new Map<string, number>();
    for (const t of taskStatuses) {
        const key = meetingKey(t.cityId, t.councilMeetingId);
        if (t.type === 'processAgenda' && t.status === 'succeeded') {
            processAgendaSucceeded.add(key);
        }
        if (t.type === 'transcribe' && TRANSCRIBE_ACTIVE_STATUSES.has(t.status)) {
            transcribeActive.add(key);
        }
        if (t.type === 'transcribe' && t.status === 'failed') {
            transcribeFailures.set(key, (transcribeFailures.get(key) ?? 0) + 1);
        }
    }

    // Candidate = processAgenda succeeded AND no transcribe that is succeeded or in flight.
    // A meeting whose only prior transcribe attempts failed is eligible again (auto-retry).
    // A body whose pipeline runs unattended (#829) rarely has an agenda PDF, so
    // its meetings are candidates without the agenda task. One of them with a
    // saved recording belongs to the unattended pass, which starts and retries
    // it: the two passes run in the same tick, and a meeting that both started
    // could keep the URL of the one whose task was refused.
    const candidates = meetings.filter(m => {
        const key = meetingKey(m.cityId, m.id);
        if (transcribeActive.has(key)) return false;
        if (pipelineRunsUnattended(m.administrativeBody)) return !m.youtubeUrl;
        return processAgendaSucceeded.has(key);
    });

    if (candidates.length === 0) {
        return { ...empty, candidates: 0 };
    }

    // Resolve + list videos once per distinct channel (quota-friendly).
    const channelVideos = new Map<string, YouTubeVideo[]>();
    const channelErrors = new Map<string, string>();
    const channelIds = new Map<string, string>();
    const liveStreams = new Map<string, Promise<Broadcast[]>>();
    async function getChannelVideos(channelUrl: string): Promise<YouTubeVideo[]> {
        if (channelVideos.has(channelUrl)) return channelVideos.get(channelUrl)!;
        if (channelErrors.has(channelUrl)) throw new Error(channelErrors.get(channelUrl)!);
        try {
            const channelId = await resolveChannelId(channelUrl);
            if (!channelId) throw new Error(`Could not resolve channel id from ${channelUrl}`);
            channelIds.set(channelUrl, channelId);
            // A cached negative observation must never clear the restart guard.
            const videos = await listRecentChannelVideos(channelId, { fresh: true });
            channelVideos.set(channelUrl, videos);
            return videos;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            channelErrors.set(channelUrl, msg);
            throw error;
        }
    }

    const results: PollLivestreamsMeetingResult[] = [];
    let matched = 0;
    let multipleMeetings = 0;
    let exhausted = 0;
    let skipped = 0;
    let errors = 0;
    let transcribesTriggered = 0;
    // One alert per run for every meeting whose matcher keeps failing: one outage, one alert.
    const matcherFailures: LivestreamMatcherFailure[] = [];

    for (const meeting of candidates) {
        const cityId = meeting.cityId;
        const meetingId = meeting.id;
        const channelUrl = meeting.administrativeBody!.youtubeChannelUrl!;
        let matcherAnswered = false;
        let matcherFailure: string | undefined;

        try {
            const restartKey = `oc:livestream:restart-alert:${cityId}:${meetingId}`;
            if (await cacheHas(restartKey)) {
                skipped++;
                results.push({ cityId, meetingId, decision: 'match', action: 'restart_manual' });
                continue;
            }

            const channelRecordings = await getChannelVideos(channelUrl);
            const videos = plausibleRecordings(meeting.dateTime, channelRecordings);
            const meetingContext = {
                    name: meetingLabelInCity(meeting, 'el'),
                    name_en: meetingLabelInCity(meeting, 'en'),
                    dateTime: meeting.dateTime,
                    kind: meeting.kind,
                    urgent: meeting.urgent,
                    sessionNumber: meeting.sessionNumber,
                    administrativeBodyName: meeting.administrativeBody!.name,
                    subjectNames: meeting.subjects.map(s => s.name),
            };
            const decision = await matchMeetingToVideo(meetingContext, videos);
            matcherAnswered = true;

            // Guard: only honor a videoId the channel actually returned.
            const matchedVideo = decision.videoId
                ? videos.find(v => v.videoId === decision.videoId)
                : undefined;

            if (
                decision.decision === 'match' &&
                matchedVideo &&
                decision.confidence >= MATCH_CONFIDENCE_THRESHOLD
            ) {
                const videoUrl = watchUrl(matchedVideo.videoId);
                const attempts = transcribeFailures.get(meetingKey(cityId, meetingId)) ?? 0;

                // Only the video we already burned attempts on is capped. A different video means the
                // council re-uploaded — with working audio, after a silent recording — and that is the
                // one recovery path needing no human, so it always gets a fresh start.
                //
                // Compared by video id: a stored youtu.be link, or a watch URL a human pasted with a
                // timestamp on it, names the same video as watchUrl() without matching it as a string,
                // and reading that as a new upload would hand the same video an unlimited budget.
                const attemptedVideoId = parseVideoId(meeting.youtubeUrl);
                if (attemptedVideoId === matchedVideo.videoId && attempts >= MAX_AUTO_TRANSCRIBE_ATTEMPTS) {
                    exhausted++;
                    const dedupKey = `oc:livestream:exhausted-alert:${cityId}:${meetingId}:${matchedVideo.videoId}`;
                    const base = { cityId, meetingId, decision: 'match' as const, videoId: matchedVideo.videoId, confidence: decision.confidence };

                    if (dryRun) {
                        results.push({ ...base, action: 'dry_run' });
                    } else if (await cacheHas(dedupKey)) {
                        results.push({ ...base, action: 'alerted_exhausted_skipped' });
                    } else {
                        await sendLivestreamRetriesExhaustedAlert({
                            cityId,
                            cityName: meeting.city.name,
                            meetingId,
                            meetingName: meetingLabelInCity(meeting, 'el'),
                            videoUrl,
                            videoTitle: matchedVideo.title,
                            attempts,
                            errors: await distinctFailureErrors(cityId, meetingId),
                        });
                        await cacheSetJSON(dedupKey, 1, ALERT_DEDUP_TTL_SECONDS);
                        results.push({ ...base, action: 'alerted_exhausted' });
                    }
                    continue;
                }

                if (transcribesTriggered >= MAX_TRANSCRIBES_PER_RUN) {
                    skipped++;
                    results.push({ cityId, meetingId, decision: 'match', videoId: matchedVideo.videoId, confidence: decision.confidence, action: 'skipped', error: 'per-run cap reached' });
                    continue;
                }

                if (matchedVideo.broadcastEndedAt) {
                    const base = { cityId, meetingId, decision: 'match' as const, videoId: matchedVideo.videoId, confidence: decision.confidence };
                    if (now.getTime() < Date.parse(matchedVideo.broadcastEndedAt) + RESTART_WINDOW_MS) {
                        skipped++;
                        results.push({ ...base, action: 'awaiting_restart_window' });
                        continue;
                    }
                    const channelId = channelIds.get(channelUrl)!;
                    if (!liveStreams.has(channelId)) liveStreams.set(channelId, listLiveChannelStreams(channelId));
                    matcherAnswered = false;
                    const live = await liveStreams.get(channelId)!;
                    matcherAnswered = true;
                    const nearby = restartGroup(matchedVideo, [...videos, ...plausibleRecordings(meeting.dateTime, live)]);
                    const sameMeeting = [matchedVideo];
                    for (const candidate of nearby) {
                        if (candidate.videoId === matchedVideo.videoId) continue;
                        matcherAnswered = false;
                        const association = await matchMeetingToVideo(meetingContext, [candidate], matchedVideo);
                        matcherAnswered = true;
                        if (association.decision === 'match' && association.videoId === candidate.videoId &&
                            association.confidence >= MATCH_CONFIDENCE_THRESHOLD) sameMeeting.push(candidate);
                    }
                    const group = restartGroup(matchedVideo, sameMeeting);
                    if (group.length > 1) {
                        const restartVideoIds = group.map(stream => stream.videoId);
                        if (!dryRun && await claimAlertWindow(restartKey, ALERT_DEDUP_TTL_SECONDS)) {
                            await sendLivestreamRestartAlert({
                                cityId, cityName: meeting.city.name, meetingId,
                                meetingName: meetingLabelInCity(meeting, 'el'),
                                channelUrl,
                                videoUrls: restartVideoIds.map(watchUrl),
                            });
                        }
                        skipped++;
                        results.push({ ...base, action: 'restart_manual', restartVideoIds });
                        continue;
                    }
                }

                if (dryRun) {
                    results.push({ cityId, meetingId, decision: 'match', videoId: matchedVideo.videoId, confidence: decision.confidence, action: 'dry_run' });
                    matched++;
                    continue;
                }

                await requestTranscribeInternal(videoUrl, meetingId, cityId);
                transcribesTriggered++;
                matched++;

                // One announcement per video, not one per retry: without this a meeting that keeps
                // failing re-posts the same "matched" alert on every poll tick.
                //
                // Both awaited, so the marker is written before the cron request can return — a
                // detached write can be dropped when the runtime freezes, and a lost marker means
                // the duplicate alerts this key exists to prevent. Nothing is given up by blocking:
                // the webhook transport logs HTTP and network failures without rejecting, so there
                // is no delivery signal a non-blocking send could have acted on anyway.
                const matchedAlertKey = `oc:livestream:matched-alert:${cityId}:${meetingId}:${matchedVideo.videoId}`;
                if (!(await cacheHas(matchedAlertKey))) {
                    await sendLivestreamMatchedAlert({
                        cityId,
                        cityName: meeting.city.name,
                        meetingId,
                        meetingName: meetingLabelInCity(meeting, 'el'),
                        videoUrl,
                        videoTitle: matchedVideo.title,
                        confidence: decision.confidence,
                        reasoning: decision.reasoning,
                    }).catch(err => console.error('[pollLivestreams] matched alert failed:', err));
                    await cacheSetJSON(matchedAlertKey, 1, ALERT_DEDUP_TTL_SECONDS);
                }

                results.push({ cityId, meetingId, decision: 'match', videoId: matchedVideo.videoId, confidence: decision.confidence, action: 'transcribe_triggered' });
            } else if (decision.decision === 'multiple_meetings') {
                multipleMeetings++;
                const dedupKey = `oc:livestream:multi-alert:${cityId}:${meetingId}`;
                const alreadyAlerted = await cacheHas(dedupKey);

                if (dryRun) {
                    results.push({ cityId, meetingId, decision: 'multiple_meetings', videoId: decision.videoId, action: 'dry_run' });
                } else if (alreadyAlerted) {
                    results.push({ cityId, meetingId, decision: 'multiple_meetings', videoId: decision.videoId, action: 'alerted_multiple_skipped' });
                } else {
                    const videoUrl = matchedVideo ? watchUrl(matchedVideo.videoId) : undefined;
                    await sendLivestreamMultipleMeetingsAlert({
                        cityId,
                        cityName: meeting.city.name,
                        meetingId,
                        meetingName: meetingLabelInCity(meeting, 'el'),
                        channelUrl,
                        videoUrl,
                        reasoning: decision.reasoning,
                    });
                    // Marked once the send has settled. Note this is not proof of delivery: the
                    // webhook transport logs an HTTP or network failure without rejecting, so a
                    // dropped alert still suppresses its repeats for the marker's lifetime.
                    await cacheSetJSON(dedupKey, 1, ALERT_DEDUP_TTL_SECONDS);
                    results.push({ cityId, meetingId, decision: 'multiple_meetings', videoId: decision.videoId, action: 'alerted_multiple' });
                }
            } else {
                // no_match, or a match below the confidence threshold → retry next run.
                skipped++;
                results.push({ cityId, meetingId, decision: decision.decision, confidence: decision.confidence, action: 'skipped' });
            }
        } catch (error) {
            errors++;
            const msg = error instanceof Error ? error.message : String(error);
            console.error(`[pollLivestreams] error for ${cityId}/${meetingId}:`, msg);
            results.push({ cityId, meetingId, decision: 'error', action: 'error', error: msg });
            // Discovery and matching failures share a counter. Dispatch failures
            // count against the transcribe retry budget instead.
            if (!matcherAnswered) matcherFailure = msg;
        } finally {
            // In finally, because the branches above leave the loop body with continue.
            if (!dryRun) {
                const failing = await recordMatcherOutcome({
                    cityId,
                    cityName: meeting.city.name,
                    meetingId,
                    meetingName: meetingLabelInCity(meeting, 'el'),
                }, matcherFailure).catch(err => {
                    console.error('[pollLivestreams] matcher failure count failed:', err);
                    return undefined;
                });
                if (failing) matcherFailures.push(failing);
            }
        }
    }

    if (matcherFailures.length > 0) {
        await sendLivestreamMatcherFailingAlert(matcherFailures)
            .catch(err => console.error('[pollLivestreams] matcher failing alert failed:', err));
    }

    return {
        candidates: candidates.length,
        matched,
        multipleMeetings,
        exhausted,
        skipped,
        errors,
        dryRun,
        results,
    };
}
