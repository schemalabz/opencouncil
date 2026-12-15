import { DecisionCandidate } from "@prisma/client";
import { localCalendarDate } from "@/lib/formatters/time";

/** Pure shaping for meeting decision candidates — kept prisma-free for unit tests. */

export interface MeetingCandidate {
    id: string;
    ada: string;
    title: string | null;
    pdfUrl: string;
    /**
     * The city-local calendar date (`YYYY-MM-DD`) Diavgeia published it on. Not
     * the instant: the page prints this date, and Diavgeia publishes late in the
     * evening often enough that the UTC day is the day before the city's.
     */
    publishDate: string | null;
    meetingDate: Date | null;
    decisionNumber: string | null;
    readStatus: string;
    /** The pipeline's suggested subject, if any. */
    subjectId: string | null;
    confidence: number | null;
    reasoning: string | null;
    /** Set when another subject's Decision already holds this ADA. */
    conflict: { subjectId: string; subjectName: string } | null;
}

type CandidateRow = Pick<
    DecisionCandidate,
    'id' | 'ada' | 'title' | 'pdfUrl' | 'publishDate' | 'meetingDate' | 'decisionNumber'
    | 'readStatus' | 'subjectId' | 'confidence' | 'reasoning'
>;

export interface AdaHolder {
    ada: string;
    subjectId: string;
    subjectName: string;
    /**
     * The city and the meeting of the holding subject, so a page can link to
     * it. The holder can be in another city: an admin can type any ΑΔΑ.
     */
    cityId: string;
    councilMeetingId: string;
}

/**
 * The holder of a candidate's ΑΔΑ when that holding is a conflict: a subject
 * other than the one the candidate suggests holds it. A holder that is the
 * suggested subject is a stale claim (an admin linked it by hand), not a
 * conflict. The meeting page and the decisions overview both decide with this
 * (see `meetingDocumentQueues` for the parity).
 */
export function conflictingHolder<H extends { subjectId: string }>(
    holder: H | undefined, suggestedSubjectId: string | null,
): H | null {
    return holder && holder.subjectId !== suggestedSubjectId ? holder : null;
}

/**
 * Pure: attach conflict info (which subject's Decision holds each ADA) to
 * candidate rows, and put the publish instant on the city's calendar.
 *
 * @param timeZone - The city's timezone. Always City.timezone; realms make
 * Athens an assumption, not a fact.
 */
export function shapeCandidates(rows: CandidateRow[], holders: AdaHolder[], timeZone: string): MeetingCandidate[] {
    const holderByAda = new Map(holders.map(h => [h.ada, h]));
    return rows.map(r => {
        const holder = conflictingHolder(holderByAda.get(r.ada), r.subjectId);
        return {
            id: r.id,
            ada: r.ada,
            title: r.title,
            pdfUrl: r.pdfUrl,
            publishDate: r.publishDate ? localCalendarDate(r.publishDate, timeZone) : null,
            meetingDate: r.meetingDate,
            decisionNumber: r.decisionNumber,
            readStatus: r.readStatus,
            subjectId: r.subjectId,
            confidence: r.confidence,
            reasoning: r.reasoning,
            conflict: holder ? { subjectId: holder.subjectId, subjectName: holder.subjectName } : null,
        };
    });
}
