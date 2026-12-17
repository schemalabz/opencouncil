import { getConflictingCandidates, type CandidateConflict } from './decisionCandidates';
import { DEFAULT_TIMEZONE } from '@/lib/formatters/time';
import {
    fetchDecisionFacts, deriveMeetingDocuments, deriveMissingSessionGroups, meetingMeasurement,
    type AdaHolderFacts, type CandidateFacts, type DecisionFacts, type MeetingDocuments, type MeetingFacts,
    type MissingSessionGroup,
} from './decisionHealth';
import {
    accumulateMeeting, collectMeetingCandidateStats, compareDecisionNumbers, compareMeetingWork,
    emptyCoverage, meetingHasWork, meetingKey, DOCS_PER_MEETING_CAP,
    type MeetingWork,
} from './decisionHealthDerive';

/**
 * On-demand detail for one city's row on the decisions overview. Fetched only
 * when the row expands. Every number derives from the same facts fetch as the
 * overview counts (see decisionHealth.ts for the responseBody rule), and the
 * documents come from the same per-meeting derivation, so a city's count is
 * the sum of its meeting rows.
 */

// Rows project the Prisma-derived facts types (Pick), so a schema change that
// renames a column fails here at compile time instead of drifting.

/** One document waiting on a meeting. */
export type MeetingDocument = Pick<CandidateFacts, 'id' | 'ada' | 'decisionNumber' | 'title' | 'pdfUrl'>;

/** A waiting document whose ΑΔΑ another subject's decision already holds. */
export interface MeetingConflictDocument {
    document: MeetingDocument;
    holder: AdaHolderFacts;
    /** Present when the overview can resolve the claim; otherwise the document is view-only. */
    claim: CandidateConflict | null;
}

/**
 * One meeting of the city's worklist: its identity and the fields its title
 * derives from, its coverage when the meeting is measured, the counts of the
 * documents waiting on it, and the documents themselves. The counts are the
 * totals; each document list holds at most DOCS_PER_MEETING_CAP rows.
 */
export type CityMeetingRow =
    Pick<MeetingFacts, 'id' | 'name' | 'name_en' | 'kind' | 'urgent' | 'sessionNumber' | 'dateTime' | 'administrativeBodyId'>
    & MeetingWork
    & {
        /** City-local calendar date of the session. */
        sessionDate: string;
        /**
         * Waiting documents beyond the subjects that lack a decision: the
         * agenda is probably missing items. Only read documents that suggest
         * no subject count. A document that names a subject points at an item
         * the agenda has, and an unread document suggests nothing yet. The
         * mark has no age condition: a meeting younger than MATURITY_DAYS
         * compares its documents with its own eligible subjects. A meeting
         * that is not counted (postponed, cancelled, or of a kind that takes
         * no decisions) has no agenda to miss items, and its surplus is 0.
         */
        surplus: number;
        conflictDocuments: MeetingConflictDocument[];
        unplacedDocuments: MeetingDocument[];
    };

export interface CityDecisionDetail {
    /**
     * The city's worklist: every meeting holding work, worst first. A meeting
     * with nothing to do is absent, so the list never shows a row a reader
     * cannot act on. Not capped: the page caps the rows it renders, and every
     * count it shows sums these rows.
     */
    meetings: CityMeetingRow[];
    missingSessions: MissingSessionGroup[];
    /** The city's timezone, for the dates and the meeting titles of the rows. */
    timezone: string;
}

export async function getCityDecisionDetail(cityId: string): Promise<CityDecisionDetail> {
    const [facts, claims] = await Promise.all([
        fetchDecisionFacts(null, cityId),
        getConflictingCandidates({ cityId }),
    ]);

    // The work filter is the caller's: deriveMeetingRows returns every
    // meeting, so a caller that needs all of them can use it as it is.
    return {
        meetings: deriveMeetingRows(facts, deriveMeetingDocuments(facts, claims), new Date()).filter(meetingHasWork),
        missingSessions: deriveMissingSessionGroups(facts),
        timezone: facts.cities[0]?.timezone ?? DEFAULT_TIMEZONE,
    };
}

const toDocument = (c: CandidateFacts): MeetingDocument =>
    ({ id: c.id, ada: c.ada, decisionNumber: c.decisionNumber, title: c.title, pdfUrl: c.pdfUrl });

/**
 * One row per meeting, worst first, unfiltered and uncapped. Coverage comes
 * from the same meetingMeasurement the overview folds, so a meeting row can
 * never disagree with the city bar above it.
 */
export function deriveMeetingRows(
    facts: DecisionFacts, documents: Map<string, MeetingDocuments>, now: Date,
): CityMeetingRow[] {
    const stats = collectMeetingCandidateStats(facts.candidates);
    const failedMeetingKeys = new Set([...facts.latestPollByMeeting.entries()]
        .filter(([, poll]) => poll.status === 'failed').map(([key]) => key));

    return facts.meetings
        .map((m): CityMeetingRow => {
            const key = meetingKey(m.cityId, m.id);
            const docs = documents.get(key) ?? { unplaced: [], conflicts: [] };
            const measured = meetingMeasurement(facts, stats, m, now);
            let coverage: CityMeetingRow['coverage'];
            if (typeof measured === 'string') coverage = measured;
            else accumulateMeeting(coverage = emptyCoverage(), measured);
            const readUnsuggested = docs.unplaced.filter(c => c.subjectId === null && c.readStatus !== 'unread').length;
            return {
                id: m.id, name: m.name, name_en: m.name_en, kind: m.kind, urgent: m.urgent, sessionNumber: m.sessionNumber,
                dateTime: m.dateTime, administrativeBodyId: m.administrativeBodyId,
                sessionDate: m.localDate,
                coverage,
                surplus: coverage === 'notCounted' ? 0
                    : Math.max(readUnsuggested - m.subjects.filter(s => !s.linked).length, 0),
                unplaced: docs.unplaced.length,
                conflicts: docs.conflicts.length,
                pollFailed: failedMeetingKeys.has(key),
                conflictDocuments: docs.conflicts.slice(0, DOCS_PER_MEETING_CAP).map(cf => ({
                    document: toDocument(cf.candidate), holder: cf.holder, claim: cf.claim,
                })),
                unplacedDocuments: [...docs.unplaced]
                    .sort((a, b) => compareDecisionNumbers(a.decisionNumber, b.decisionNumber))
                    .slice(0, DOCS_PER_MEETING_CAP)
                    .map(toDocument),
            };
        })
        .sort(compareMeetingWork);
}
