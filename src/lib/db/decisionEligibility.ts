import { Prisma, type BodyTier, type CityStatus, type MeetingKind, type MeetingScheduleStatus } from '@prisma/client';
import { CUSTOMER_CITY_WHERE, isCustomer } from '@/lib/cityStatus';
import { TAKES_PLACE_WHERE, takesPlace } from '@/lib/meetingLifecycleRules';
import { getPollableMeetingDateRange, takesNoDecisions, TAKES_DECISIONS_WHERE } from '@/lib/tasks/pollDecisionsBackoff';

/**
 * Which subjects can carry a decision — the single definition, shared by every
 * query that filters on eligibility. Lives outside the server-only modules so
 * non-Next callers (tsx scripts) can reach the queries.
 *
 * The SQL twin of `isRecordSubject` in `@/lib/utils/subjects`, plus the
 * `withdrawn` and `noDecision` clauses the in-memory rule leaves to its callers
 * (the decisions page lists such rows, it just never counts them as pending). Postgres
 * evaluates one and V8 the other, so nothing can make them agree by
 * construction — keep the two in step by hand. When they disagree, the poll
 * and the counts take a subject the page has no row for, which reads as a gap
 * nothing on the page can ever clear.
 */
export const DECISION_ELIGIBLE_SUBJECT_WHERE = {
    withdrawn: false,
    // The office marked that the body took no decision on the item (issue 1029):
    // no document exists to look for.
    noDecision: false,
    OR: [
        // An agenda position counts only for a subject that carries no
        // non-agenda register. Spelled as a positive `nonAgendaReason: null`
        // rather than a `not: 'beforeAgenda'`, which would leave the answer
        // to how Prisma renders a negation over a nullable column.
        { agendaItemIndex: { not: null }, nonAgendaReason: null },
        { nonAgendaReason: 'outOfAgenda' as const },
    ],
} satisfies Prisma.SubjectWhereInput;

/**
 * The subjects of the record, withdrawn ones included: the SQL twin of
 * `isRecordSubject`. The minutes list a withdrawn item, so an agenda whose
 * every item was withdrawn is still an agenda, with nothing left to decide.
 */
export const RECORD_SUBJECT_WHERE = { OR: DECISION_ELIGIBLE_SUBJECT_WHERE.OR } satisfies Prisma.SubjectWhereInput;

/**
 * A subject whose decision document is not linked yet: it has no Decision, or
 * only the decision the office entered from its Draft Minutes (issue 1029),
 * which has no document. The poll looks for the document of both.
 */
export const AWAITING_DOCUMENT_SUBJECT_WHERE = {
    AND: [{ OR: [{ decision: null }, { decision: { pdfUrl: null } }] }],
} satisfies Prisma.SubjectWhereInput;

// A meeting still waiting on decisions: a decision-eligible subject without
// one, and not a meeting that takes no decisions (see takesNoDecisions, which
// covers a secondary body's meeting). What the cron and
// follow-up polls both require before polling a meeting. A postponed or
// cancelled meeting took no decisions on its date.
export const AWAITING_DECISIONS_MEETING_WHERE = {
    ...TAKES_DECISIONS_WHERE,
    ...TAKES_PLACE_WHERE,
    subjects: { some: { ...DECISION_ELIGIBLE_SUBJECT_WHERE, ...AWAITING_DOCUMENT_SUBJECT_WHERE } },
} satisfies Prisma.CouncilMeetingWhereInput;

/**
 * A subject whose linked decision was never read, or whose reading was reset:
 * the PDF download or the reader failed, and the next poll reads it again. The
 * office's entry with no document has nothing to read. A
 * reading of an old version is stored, so it does not count here: a deploy that
 * raises the version must not make the cron read every past document again.
 */
const UNREAD_DECISION_SUBJECT_WHERE = {
    ...DECISION_ELIGIBLE_SUBJECT_WHERE,
    decision: { is: { pdfUrl: { not: null }, extraction: { equals: Prisma.AnyNull } } },
} satisfies Prisma.SubjectWhereInput;

/** A body whose decisions a poll reads: it has a conventions record. */
const READS_DECISIONS_WHERE = { is: { decisionConventions: { not: Prisma.AnyNull } } } satisfies Prisma.CouncilMeetingWhereInput['administrativeBody'];

/** The subjects of a meeting whose linked decision a poll should have read, and did not. */
export function owedReadingWhere(cityId: string, councilMeetingId: string) {
    return {
        ...UNREAD_DECISION_SUBJECT_WHERE,
        cityId,
        councilMeetingId,
        councilMeeting: { administrativeBody: READS_DECISIONS_WHERE },
    } satisfies Prisma.SubjectWhereInput;
}

/**
 * The meetings that the decision-polling cron polls on its own: in the pollable
 * date window, in a supported city with a Diavgeia org uid, and waiting on a
 * decision or on the reading of a linked one. A body with no conventions record
 * gets no reading from a poll, so its unread decisions do not count.
 * Each poll is a paid task, so a pending or demo city is polled only when an
 * admin asks for it. The cron and the polling stats both read this one filter,
 * so the stats list exactly the meetings that the cron can still poll.
 */
export function decisionPollCandidateWhere(now: Date = new Date()) {
    return {
        ...TAKES_DECISIONS_WHERE,
        ...TAKES_PLACE_WHERE,
        OR: [
            { subjects: AWAITING_DECISIONS_MEETING_WHERE.subjects },
            { administrativeBody: READS_DECISIONS_WHERE, subjects: { some: UNREAD_DECISION_SUBJECT_WHERE } },
        ],
        dateTime: getPollableMeetingDateRange(now),
        city: { diavgeiaUid: { not: null }, ...CUSTOMER_CITY_WHERE },
    } satisfies Prisma.CouncilMeetingWhereInput;
}

/**
 * `decisionPollCandidateWhere` in memory, for a meeting that is waiting on
 * decisions: whether the cron polls it on its own. The minutes wait for such
 * a poll and nothing else; a meeting no poll will reach must not wait for one.
 * Keep the two in step, as the eligibility pair above.
 */
export function isPolledOnItsOwn(meeting: {
    dateTime: Date;
    scheduleStatus: MeetingScheduleStatus;
    kind: MeetingKind | null;
    continuationOf: { kind: MeetingKind | null } | null;
    city: { diavgeiaUid: string | null; status: CityStatus };
    administrativeBody: { tier: BodyTier } | null;
}, now: Date = new Date()): boolean {
    const window = getPollableMeetingDateRange(now);
    return takesPlace(meeting)
        && !takesNoDecisions(meeting)
        && meeting.dateTime >= window.gte && meeting.dateTime <= window.lte
        && meeting.city.diavgeiaUid !== null
        && isCustomer(meeting.city.status);
}
