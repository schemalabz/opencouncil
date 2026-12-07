/**
 * Bulk deletion of utterances, for DELETE /api/utterances.
 *
 * Not a "use server" file: every export of such a file can become a Server
 * Action that a browser calls without the route. deleteUtterances checks
 * authorization itself, and it enforces MAX_BULK_DELETE_IDS so that a caller
 * that skips the route cannot send an unbounded list.
 */
import 'server-only';
import prisma from './prisma';
import { withUserAuthorizedToEdit } from '../auth';
import { ApiError, BadRequestError } from '@/lib/api/errors';
import { MAX_BULK_DELETE_IDS } from '@/lib/utils/utterance-deletion';

type BulkDeleteUtteranceResult = {
    utteranceId: string;
    segmentId: string | null;
};

export async function deleteUtterances(utteranceIds: string[]): Promise<BulkDeleteUtteranceResult[]> {
    if (utteranceIds.length > MAX_BULK_DELETE_IDS) {
        throw new BadRequestError(`Cannot delete more than ${MAX_BULK_DELETE_IDS} utterances at once`);
    }

    try {
        const uniqueUtteranceIds = Array.from(new Set(utteranceIds));
        if (uniqueUtteranceIds.length === 0) {
            return [];
        }

        const utterances = await prisma.utterance.findMany({
            where: { id: { in: uniqueUtteranceIds } },
            select: {
                id: true,
                speakerSegmentId: true,
                speakerSegment: {
                    select: {
                        cityId: true,
                        meetingId: true
                    }
                }
            }
        });

        const meetingScopes = new Map(utterances.map(utterance => [
            JSON.stringify([utterance.speakerSegment.cityId, utterance.speakerSegment.meetingId]),
            { cityId: utterance.speakerSegment.cityId, councilMeetingId: utterance.speakerSegment.meetingId }
        ]));
        for (const scope of meetingScopes.values()) {
            await withUserAuthorizedToEdit(scope);
        }

        const foundUtteranceIds = utterances.map(utterance => utterance.id);
        const affectedSegmentIds = Array.from(new Set(utterances.map(utterance => utterance.speakerSegmentId)));

        await prisma.$transaction(async (tx) => {
            if (foundUtteranceIds.length > 0) {
                await tx.utterance.deleteMany({
                    where: { id: { in: foundUtteranceIds } }
                });
            }

            if (affectedSegmentIds.length === 0) {
                return;
            }

            const remainingUtterances = await tx.utterance.findMany({
                where: {
                    speakerSegmentId: { in: affectedSegmentIds }
                },
                select: {
                    speakerSegmentId: true,
                    startTimestamp: true,
                    endTimestamp: true
                }
            });

            const remainingBySegment = new Map<string, Array<{ startTimestamp: number; endTimestamp: number }>>();
            for (const utterance of remainingUtterances) {
                const segmentUtterances = remainingBySegment.get(utterance.speakerSegmentId);
                if (segmentUtterances) {
                    segmentUtterances.push({
                        startTimestamp: utterance.startTimestamp,
                        endTimestamp: utterance.endTimestamp
                    });
                } else {
                    remainingBySegment.set(utterance.speakerSegmentId, [{
                        startTimestamp: utterance.startTimestamp,
                        endTimestamp: utterance.endTimestamp
                    }]);
                }
            }

            for (const segmentId of affectedSegmentIds) {
                const segmentUtterances = remainingBySegment.get(segmentId);
                if (!segmentUtterances || segmentUtterances.length === 0) {
                    continue;
                }

                const timestamps = segmentUtterances.flatMap((utterance) => [utterance.startTimestamp, utterance.endTimestamp]);
                await tx.speakerSegment.update({
                    where: { id: segmentId },
                    data: {
                        startTimestamp: Math.min(...timestamps),
                        endTimestamp: Math.max(...timestamps)
                    }
                });
            }
        });

        const segmentByUtteranceId = new Map(utterances.map(utterance => [utterance.id, utterance.speakerSegmentId]));
        return uniqueUtteranceIds.map((utteranceId) => ({
            utteranceId,
            segmentId: segmentByUtteranceId.get(utteranceId) ?? null
        }));
    } catch (error) {
        if (error instanceof ApiError) {
            throw error;
        }
        console.error('Error deleting utterances:', error);
        throw new Error('Failed to delete utterances');
    }
}
