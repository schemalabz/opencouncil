import type { CityDecisionDetail } from '@/lib/db/decisionHealthDetail';

/**
 * The city detail seen through one administrative body: only the meetings of
 * the body. Orphan documents (missing sessions) belong to no meeting, so they
 * belong to no body and drop out.
 */
export function narrowDetailToBody(detail: CityDecisionDetail, bodyId: string | null): CityDecisionDetail {
    return {
        ...detail,
        meetings: detail.meetings.filter(m => m.administrativeBodyId === bodyId),
        missingSessions: [],
    };
}
