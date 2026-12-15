import type {
    CityDecisionDetail, CityMeetingRow, MeetingConflictDocument, MeetingDocument,
} from '@/lib/db/decisionHealthDetail';
// Value imports here reach the client bundle: only the Prisma-free derive
// module may be imported for its values, never decisionHealthDetail.
import { DOCS_PER_MEETING_CAP } from '@/lib/db/decisionHealthDerive';

/**
 * The expansion's list model. The meeting is the unit, because the meeting is
 * what a reader opens and acts on: it carries a coverage number, it carries the
 * waiting documents, and it is one page.
 *
 * Orphan documents are deliberately not here. A document that declares a
 * session we do not hold belongs to no meeting and no body, so it leaves this
 * structure entirely and renders as a city-level bucket, grouped by the date it
 * declares — the only structure it has. Mixing the two under one date bucket is
 * what made a same-day meeting and a missing session collide.
 *
 * Pure, so the grouping unit-tests without a database.
 */

export type MeetingListRow =
    | { kind: 'conflict'; conflict: MeetingConflictDocument }
    | { kind: 'unplaced'; document: MeetingDocument };

export interface MeetingGroup {
    meeting: CityMeetingRow;
    rows: MeetingListRow[];
    /** Documents of the filter beyond DOCS_PER_MEETING_CAP, summarised rather than listed. */
    hiddenRows: number;
}

export type ListFilter = 'pending' | 'conflicts' | 'unplaced' | 'noSession';

/** Which meeting rows a filter keeps. `noSession` keeps none: it is the orphan bucket's own filter. */
function keepsMeeting(filter: ListFilter, meeting: CityMeetingRow): boolean {
    switch (filter) {
        case 'pending': return true;
        case 'conflicts': return meeting.conflicts > 0;
        case 'unplaced': return meeting.unplaced > 0;
        case 'noSession': return false;
    }
}

export function buildMeetingGroups(meetings: CityMeetingRow[], filter: ListFilter): MeetingGroup[] {
    const showConflicts = filter === 'pending' || filter === 'conflicts';
    const showUnplaced = filter === 'pending' || filter === 'unplaced';

    return meetings
        .filter(m => keepsMeeting(filter, m))
        .map((meeting): MeetingGroup => {
            const rows: MeetingListRow[] = [
                ...(showConflicts ? meeting.conflictDocuments.map(conflict => ({ kind: 'conflict' as const, conflict })) : []),
                ...(showUnplaced ? meeting.unplacedDocuments.map(document => ({ kind: 'unplaced' as const, document })) : []),
            ].slice(0, DOCS_PER_MEETING_CAP);
            // The counts, not the lists: the data layer already capped each list.
            const total = (showConflicts ? meeting.conflicts : 0) + (showUnplaced ? meeting.unplaced : 0);
            return { meeting, rows, hiddenRows: total - rows.length };
        });
}

/** What the filter chips count: the documents of the given meeting rows. */
export function documentCounts(meetings: CityMeetingRow[]): { conflicts: number; unplaced: number } {
    return {
        conflicts: meetings.reduce((n, m) => n + m.conflicts, 0),
        unplaced: meetings.reduce((n, m) => n + m.unplaced, 0),
    };
}

/** Total orphan documents, for the bucket's heading and the filter chip. */
export function orphanDocumentCount(detail: Pick<CityDecisionDetail, 'missingSessions'>): number {
    return detail.missingSessions.reduce((n, g) => n + g.documents.length, 0);
}
