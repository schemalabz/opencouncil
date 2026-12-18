import "server-only";
import { retentionCutoff } from '../meetingRetention';
import { retireMeetingAsset } from '../muxCleanup';
import { TranscribeResult } from "../apiTypes";
import { CouncilMeeting, SpeakerSegment } from "@prisma/client";
import { Utterance as ApiUtterance } from "../apiTypes";
import prisma from "../db/prisma";
import { withRight } from "../auth";
import { buildUnknownSpeakerLabel } from "@/lib/utils/unknownSpeakerLabel";
import { requestTranscribeInternal, deleteExistingSpeakerData } from "./transcribeInternal";
import { requestFixTranscriptInternal } from "./fixTranscriptInternal";
import { autoTriggerTask } from "./autoTrigger";
import { meetingLabelInCity } from '@/lib/meetingName';
import { ConflictError, NotFoundError } from '@/lib/api/errors';
import { webUrl } from '@/lib/zod-schemas/primitives';
import { PipelineBusyError, TaskAlreadyExistsError, taskScope } from './types';
import { getConsentedPersonIds } from "@/lib/db/voicePrintConsentRule";

// Full-precision doubles are near-incompressible and inflate the meeting page
// payload; 4 significant figures is far finer than the ASR signal warrants.
const round4 = (v: number | null | undefined) => (v == null ? null : Number(v.toPrecision(4)));

/**
 * Public entry point for transcription. Authorizes the caller, then delegates to
 * requestTranscribeInternal (which the unauthenticated poll-livestreams cron also calls).
 * A refusal comes back as a value: production Next hides the message of an
 * error that a Server Action throws.
 */
export async function requestTranscribe(youtubeUrl: string, councilMeetingId: string, cityId: string, options: {
    force?: boolean;
    fast?: boolean;
} = {}): Promise<{ ok: true } | { ok: false; message: string }> {
    await withRight('tasks.run', taskScope({ type: 'transcribe', cityId, councilMeetingId }));

    // The URL reaches yt-dlp on the task server and the public meeting page,
    // so the same rule as the REST and MCP paths applies: http(s) only.
    const mediaUrl = webUrl().safeParse(youtubeUrl);
    if (!mediaUrl.success) {
        return { ok: false, message: 'The media URL must start with http:// or https://' };
    }

    try {
        await requestTranscribeInternal(mediaUrl.data, councilMeetingId, cityId, options);
        return { ok: true };
    } catch (error) {
        // Every refusal that an admin can act on comes back as a value:
        // production Next hides the message of an error that a Server Action throws.
        if (error instanceof ConflictError || error instanceof NotFoundError
            || error instanceof PipelineBusyError || error instanceof TaskAlreadyExistsError) {
            return { ok: false, message: error.message };
        }
        throw error;
    }
}

export async function handleTranscribeResult(taskId: string, response: TranscribeResult, options?: { force?: boolean }) {
    const videoUrl = response.videoUrl;
    const audioUrl = response.audioUrl;
    const muxPlaybackId = response.muxPlaybackId;

    const task = await prisma.taskStatus.findUnique({
        where: {
            id: taskId
        },
        include: {
            councilMeeting: {
                include: {
                    city: {
                        select: {
                            name_en: true,
                            timezone: true,
                            realm: true,
                        }
                    },
                    administrativeBody: { select: { name: true, name_en: true } },
                    speakerSegments: {
                        select: {
                            id: true
                        },
                        take: 1
                    }
                }
            }
        }
    });

    if (!task) {
        throw new Error('Task not found');
    }

    const existingSegmentsCount = task.councilMeeting.speakerSegments.length;

    // A rerun can precede the scheduled cleanup. Keep the old reference on failure.
    const previous = task.councilMeeting;
    const cutoff = retentionCutoff(new Date());
    if (muxPlaybackId === null && previous.muxPlaybackId && previous.dateTime < cutoff) {
        const { cityId, id } = previous;
        await retireMeetingAsset({ cityId, id, muxPlaybackId: previous.muxPlaybackId }, cutoff, false);
    }
    // A date correction after skipMux was requested can make the meeting recent again.
    const preserveMux = muxPlaybackId === null && previous.dateTime >= cutoff;
    await updateMeetingVideo(previous, videoUrl, audioUrl, preserveMux ? undefined : muxPlaybackId);

    // Pre-compute speaker segments and utterance mappings before transaction
    // This reduces time spent inside the transaction
    console.log(`Pre-computing speaker segments and utterance mappings...`);
    const preComputeStart = Date.now();

    const speakerSegmentsData = getSpeakerSegmentsFromUtterances(response.transcript.transcription.utterances);

    // Pre-map utterances to segments to avoid filtering inside transaction
    const segmentUtteranceMap = new Map<number, typeof response.transcript.transcription.utterances>();
    speakerSegmentsData.forEach((segment, index) => {
        const segmentUtterances = response.transcript.transcription.utterances.filter(
            u => u.start >= segment.startTimestamp && u.end <= segment.endTimestamp
        );
        segmentUtteranceMap.set(index, segmentUtterances);
    });

    console.log(`Pre-computed ${speakerSegmentsData.length} segments with utterances in ${((Date.now() - preComputeStart) / 1000).toFixed(2)}s`);

    // A match counts only for a person whose voiceprint consent is in force
    // now: the request sent only consented voiceprints, but a consent can
    // close while the task runs, and a replayed result may predate a
    // withdrawal. Read once, before the transaction.
    const matchedPersonIds = response.transcript.transcription.speakers
        .map(speakerInfo => speakerInfo.match)
        .filter((id): id is string => id !== null);
    const consented = await getConsentedPersonIds(matchedPersonIds);

    // Start a transaction
    console.log(`Starting transaction to create speaker segments and utterances`);
    const transactionStartTime = Date.now();

    await prisma.$transaction(async (tx) => {
        // Delete existing data only when force=true, which the callback route
        // reads from the stored request. The request itself refuses a re-run
        // without force while segments exist, so the preserve-and-log branch
        // below is a defensive fallback.
        // Note: We delete SpeakerTags (not SpeakerSegments) because the cascade relationship
        // goes from SpeakerTag -> SpeakerSegment, so deleting SpeakerTags will automatically
        // delete their associated SpeakerSegments via onDelete: Cascade
        if (options?.force) {
            await deleteExistingSpeakerData(task.councilMeetingId, task.cityId, tx);
        } else if (existingSegmentsCount > 0) {
            console.log(`Preserving ${existingSegmentsCount} existing speaker segments (force=false); duplicates may be created`);
        }

        // Create speaker tags with person identification when available
        const speakerTags = new Map<number, string>();
        let identifiedSpeakersCount = 0;
        let unknownCounter = 1;
        const nextUnknownLabel = () => buildUnknownSpeakerLabel(unknownCounter++, task.councilMeeting.city.realm);

        // Process speaker identification results
        if (response.transcript.transcription.speakers && response.transcript.transcription.speakers.length > 0) {
            console.log(`Found ${response.transcript.transcription.speakers.length} speakers in the response`);

            // First, validate all person IDs before creating any speaker tags
            for (const speakerInfo of response.transcript.transcription.speakers) {
                if (speakerInfo.match) {
                    if (!consented.has(speakerInfo.match)) {
                        console.warn(`Warning: Person with ID ${speakerInfo.match} has no voiceprint consent in force. Skipping person connection for speaker ${speakerInfo.speaker}`);
                        speakerInfo.match = null;
                        continue;
                    }

                    // Verify the person exists before attempting to connect
                    const personExists = await tx.person.findUnique({
                        where: { id: speakerInfo.match }
                    });

                    if (!personExists) {
                        console.warn(`Warning: Person with ID ${speakerInfo.match} not found. Skipping person connection for speaker ${speakerInfo.speaker}`);
                        speakerInfo.match = null; // Remove the invalid match
                    }
                }
            }

            // Create speaker tags for all speakers
            console.log(`Creating ${response.transcript.transcription.speakers.length} speaker tags...`);

            // 1. Map speaker ID to match info for quick lookup
            const speakerMatchMap = new Map(
                response.transcript.transcription.speakers.map(s => [s.speaker, s])
            );

            // 2. Get unique speakers in order of appearance from utterances
            // JavaScript Set preserves insertion order, and utterances are time-sorted
            const speakersInOrder = [...new Set(response.transcript.transcription.utterances.map(u => u.speaker))];

            // 3. Create tags in appearance order
            for (const speakerId of speakersInOrder) {
                // Skip if we already processed this speaker (just in case)
                if (speakerTags.has(speakerId)) continue;

                const matchInfo = speakerMatchMap.get(speakerId);
                const isMatched = matchInfo?.match;

                const speakerTag = await tx.speakerTag.create({
                    data: {
                        label: isMatched
                            ? `SPEAKER_${speakerId}`
                            : nextUnknownLabel(),
                        // Only connect if we verified the person exists. The match is
                        // also kept as the tag's voiceprint identification, which stays
                        // as it is when a reviewer or the transcript later changes the
                        // person. The task server decided it is a match, so it is one
                        // the method acts on.
                        ...(isMatched ? {
                            person: { connect: { id: matchInfo.match! } },
                            personSetBy: 'voiceprint' as const,
                            identifications: {
                                create: {
                                    method: 'voiceprint' as const,
                                    personId: matchInfo.match!,
                                    actionable: true,
                                    confidence: matchInfo.confidence[matchInfo.match!] ?? null,
                                },
                            },
                        } : {})
                    }
                });

                if (isMatched) {
                    identifiedSpeakersCount++;
                }

                speakerTags.set(speakerId, speakerTag.id);
            }

            // Check if there are speakers in the identified speakers list that were not in the utterances
            // This is just for logging/debugging, as we only create tags for speakers who actually speak
            const unusedSpeakers = [...speakerMatchMap.keys()].filter(id => !speakerTags.has(id));

            if (unusedSpeakers.length > 0) {
                console.log(`Note: ${unusedSpeakers.length} speakers listed in identified speakers but not found in utterances: ${unusedSpeakers.join(', ')}`);
            }
        } else {
            throw new Error('No speakers found. Process cannot continue');
        }

        console.log(`Created ${speakerTags.size} speaker tags (${identifiedSpeakersCount} identified with persons)`);

        // OPTIMIZATION: Create segments in parallel batches with nested utterances
        // This dramatically reduces database round-trips from 2N sequential to N/BATCH_SIZE parallel batches
        // Performance: ~10-50x faster than sequential processing
        console.log(`Creating ${speakerSegmentsData.length} segments with nested utterances in parallel batches...`);
        const segmentCreationStart = Date.now();

        const BATCH_SIZE = 50; // Process 50 segments at a time in parallel
        let processedSegments = 0;

        for (let i = 0; i < speakerSegmentsData.length; i += BATCH_SIZE) {
            const batch = speakerSegmentsData.slice(i, i + BATCH_SIZE);

            // Create all segments in this batch in parallel with their utterances
            await Promise.all(batch.map(async (segment, batchIndex) => {
                const segmentIndex = i + batchIndex;
                const segmentUtterances = segmentUtteranceMap.get(segmentIndex)!;

                // Create segment with nested utterances in a single DB operation
                return tx.speakerSegment.create({
                    data: {
                        startTimestamp: segment.startTimestamp,
                        endTimestamp: segment.endTimestamp,
                        speakerTag: { connect: { id: speakerTags.get(Number(segment.speakerTagId))! } },
                        meeting: { connect: { cityId_id: { cityId: task.councilMeeting.cityId, id: task.councilMeeting.id } } },
                        utterances: {
                            createMany: {
                                data: segmentUtterances.map(utterance => ({
                                    startTimestamp: utterance.start,
                                    endTimestamp: utterance.end,
                                    text: utterance.text,
                                    drift: utterance.drift,
                                    // Replayed results from transcribe versions before 4
                                    // lack the scores; null keeps "unknown" distinct from
                                    // a real value.
                                    confidence: round4(utterance.confidence),
                                    minWordConfidence: round4(utterance.minWordConfidence),
                                    totalConfidence: round4(utterance.totalConfidence),
                                }))
                            }
                        }
                    }
                });
            }));

            processedSegments += batch.length;
            const elapsed = ((Date.now() - segmentCreationStart) / 1000).toFixed(1);
            console.log(`Batch progress: ${processedSegments}/${speakerSegmentsData.length} segments created - ${elapsed}s elapsed`);
        }

        const transactionDuration = ((Date.now() - transactionStartTime) / 1000).toFixed(2);
        console.log(`Successfully created ${speakerSegmentsData.length} speaker segments with all utterances in ${transactionDuration}s`);
    }, {
        timeout: 10 * 60 * 1000, // Increased timeout due to more complex operations
        maxWait: 5000, // Maximum time to wait for a connection from the pool (5 seconds)
    });

    console.log(`Transaction completed successfully`);

    // Auto-chain the next pipeline step: a fresh transcript always needs fixing.
    // force bypasses the already-succeeded idempotency guard on re-transcribes,
    // where the prior fixTranscript applies to utterances that no longer exist.
    await autoTriggerTask(
        'fixTranscript',
        {
            cityId: task.cityId,
            meetingId: task.councilMeetingId,
            cityName: task.councilMeeting.city.name_en,
            meetingName: meetingLabelInCity(task.councilMeeting, 'en'),
            source: { taskType: 'transcribe', taskId },
        },
        () => requestFixTranscriptInternal(task.councilMeetingId, task.cityId, { force: true })
    );
}

let getSpeakerSegmentsFromUtterances = (utterances: ApiUtterance[]): SpeakerSegment[] => {
    const speakerSegments: SpeakerSegment[] = [];

    let currentSpeaker: number | null = null;
    let currentSegment: Partial<SpeakerSegment> | null = null;

    for (let i = 0; i < utterances.length; i++) {
        const utterance = utterances[i];

        if (currentSpeaker !== utterance.speaker ||
            (currentSegment && utterance.start - currentSegment.endTimestamp! > 5)) {
            // Start a new segment
            if (currentSegment) {
                speakerSegments.push(currentSegment as SpeakerSegment);
            }
            currentSegment = {
                startTimestamp: utterance.start,
                endTimestamp: utterance.end,
                speakerTagId: utterance.speaker.toString()
            };
            currentSpeaker = utterance.speaker;
        } else {
            // Continue the current segment
            currentSegment!.endTimestamp = utterance.end;
        }

        // If it's the last utterance, add the current segment
        if (i === utterances.length - 1 && currentSegment) {
            speakerSegments.push(currentSegment as SpeakerSegment);
        }
    }

    return speakerSegments;
}

let updateMeetingVideo = async (meeting: CouncilMeeting, videoUrl: string, audioUrl: string, muxPlaybackId?: string | null) => {
    const updatedMeeting = await prisma.councilMeeting.update({
        where: {
            ...(muxPlaybackId === null && { muxPlaybackId: null }),
            cityId_id: {
                cityId: meeting.cityId,
                id: meeting.id
            }
        },
        data: {
            videoUrl,
            audioUrl,
            ...(muxPlaybackId !== undefined && { muxPlaybackId })
        }
    });

    if (!updatedMeeting) {
        throw new Error('Meeting not found');
    }
}
