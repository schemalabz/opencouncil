import type { AttendanceStatus, VoteType } from '@prisma/client';
import type { Right } from '@/lib/auth/rights';
import type { DecisionTableSubject } from '@/lib/decisionsTable/rows';

/**
 * The right on the meeting that puts the names of the voters in the page data
 * and on the decisions table: whoever enters the names sees them there. The
 * voting section of the subject page asks for `admin` on top of it.
 */
export const VOTER_NAMES_RIGHT: Right = 'records.edit';

interface Person { id: string; name: string }
type Voter<P> = { voteType: VoteType; person: P };
type Attendee<P> = { status: AttendanceStatus; person: P };

/** The votes and the attendance of a subject, as a page gets them. `person` is null for a viewer who gets no names. */
export type SubjectRecord<P extends Person> = {
    votes: Voter<P | null>[];
    attendance: Attendee<P | null>[];
};

/**
 * The votes and the attendance of one subject for one viewer. A viewer without
 * `VOTER_NAMES_RIGHT` gets the rows that the result and the counts need, and no
 * person. The rows arrive in the order of the names, so they are sorted by their
 * value here: the place of a row would name its person too.
 *
 * Apply it after the shared cache and the shared fetch, which hold the full rows.
 */
export function recordForViewer<P extends Person, S extends SubjectRecord<P>>(subject: S, seesNames: boolean): Omit<S, 'votes' | 'attendance'> & SubjectRecord<P> {
    if (seesNames) return subject;
    return {
        ...subject,
        votes: subject.votes.map(({ voteType }) => ({ voteType, person: null })).sort((a, b) => a.voteType.localeCompare(b.voteType)),
        attendance: subject.attendance.map(({ status }) => ({ status, person: null })).sort((a, b) => a.status.localeCompare(b.status)),
    };
}

/** The rows that name their person, for a surface that shows only names. */
export function namedRows<P, R extends { person: P | null }>(rows: readonly R[]): (R & { person: P })[] {
    return rows.filter((row): row is R & { person: P } => row.person !== null);
}

/**
 * The same rows as the decisions table reads them. A row with no person counts
 * like any other: it gets a placeholder in place of the id.
 */
export function tableRecord(subject: SubjectRecord<Person>): Pick<DecisionTableSubject, 'votes' | 'presence'> {
    return {
        votes: subject.votes.map(({ voteType, person }) => ({ voteType, personId: person?.id })),
        presence: subject.attendance.map(({ status, person }, index) => ({ status, personId: person?.id ?? `unnamed-${index}` })),
    };
}
