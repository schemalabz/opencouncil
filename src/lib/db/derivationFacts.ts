import prisma from './prisma';
import { SUBJECT_ADDED_ORDER } from './subjectOrder';
import { DataSource, type AttendanceStatus, type Prisma, type VoteType } from '@prisma/client';
import { parseDecisionConventions, type DecisionConventions } from '@/lib/decisionConventions';
import type { EventRow } from '@/lib/derivation/types';

/**
 * The rows the derivation reads for one meeting, unshaped: the meeting with its
 * subjects and their decisions, the utterances linked to those subjects, the
 * roll-call rows and the events that sources other than the pages state, and the
 * city's people with roles. Shaping into
 * the derivation's input happens in src/lib/derivation/load.ts.
 */
export async function readDerivationRows(cityId: string, meetingId: string) {
    const meeting = await prisma.councilMeeting.findUniqueOrThrow({
        where: { cityId_id: { cityId, id: meetingId } },
        include: {
            administrativeBody: { select: { decisionConventions: true, type: true } },
            subjects: { include: { decision: true, discussedIn: { select: { id: true } } }, orderBy: [...SUBJECT_ADDED_ORDER] },
        },
    });
    // The utterances the discussion order is read from (discussionOrderKeys). The
    // derivation orders subjects by the minutes' rule, because a subject has to
    // land at the same index here as on the page: that index is what an «after
    // item 3» anchor resolves against.
    const subjectIds = meeting.subjects.map(s => s.id);
    const linkedUtterances = await getLinkedUtterances(subjectIds);
    const [rollCall, events, people] = await Promise.all([
        // Only what another source states. The pages' own roll call and events are
        // resolved by the derivation from every stored page, and the rows of source
        // `decision` are its output: reading them back would repeat a partial poll.
        prisma.meetingAttendance.findMany({ where: { cityId, councilMeetingId: meetingId, source: { not: DataSource.decision } }, select: { personId: true, status: true, source: true }, orderBy: { personId: 'asc' } }),
        getAttendanceEventsForMeeting(cityId, meetingId, { not: DataSource.decision }),
        prisma.person.findMany({ where: { cityId }, select: { id: true, roles: true } }),
    ]);
    const voted = await prisma.subjectVote.findMany({ where: { subjectId: { in: subjectIds }, source: 'decision' }, select: { subjectId: true }, distinct: ['subjectId'] });
    const subjectIdsWithStoredVotes = voted.map(r => r.subjectId).sort();
    return { meeting, linkedUtterances, rollCall, events, people, subjectIdsWithStoredVotes };
}

async function getLinkedUtterances(subjectIds: string[]) {
    if (subjectIds.length === 0) return [];
    return prisma.utterance.findMany({
        where: { discussionSubjectId: { in: subjectIds } },
        select: { discussionSubjectId: true, discussionStatus: true, startTimestamp: true, endTimestamp: true },
    });
}

const discussionOrderSubjectSelect = {
    id: true, agendaItemIndex: true, agendaSectionIndex: true, nonAgendaReason: true, withdrawn: true, noDecision: true,
    discussedIn: { select: { id: true } }, decision: { select: { decisionNumber: true } },
} satisfies Prisma.SubjectSelect;

/** What the discussion order alone is read from: `readDerivationRows` without the documents and the people. */
export async function readDiscussionOrderRows(cityId: string, meetingId: string) {
    const { subjects, administrativeBody } = await prisma.councilMeeting.findUniqueOrThrow({
        where: { cityId_id: { cityId, id: meetingId } },
        select: { administrativeBody: { select: { decisionConventions: true } }, subjects: { select: discussionOrderSubjectSelect, orderBy: [...SUBJECT_ADDED_ORDER] } },
    });
    return { subjects, decisionConventions: administrativeBody?.decisionConventions, linkedUtterances: await getLinkedUtterances(subjects.map(s => s.id)) };
}

/**
 * The meeting's stated arrivals and departures, in a fixed order, of every
 * source or of the sources that `source` selects.
 *
 * Ordered by id as well as `createdAt` because every row of one `createMany`
 * shares a timestamp, and the replay's "first wins" tie-breaks would otherwise
 * settle differently between two runs over the same rows. The minutes read every
 * source and print the events as sentences. The derivation reads the rows of the
 * other sources in this order; it writes the rows of source `decision` in this
 * order (resolveSession) and does not read them.
 */
export async function getAttendanceEventsForMeeting(cityId: string, meetingId: string, source?: Prisma.AttendanceEventWhereInput['source']) {
    return prisma.attendanceEvent.findMany({
        where: { cityId, councilMeetingId: meetingId, source },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
}

/**
 * The names of the given people of a city, by id. The derivation names a person
 * by id only; a reader with no list of the city's people asks here.
 */
export async function getPersonNames(cityId: string, personIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(personIds)];
    if (ids.length === 0) return new Map();
    const people = await prisma.person.findMany({ where: { cityId, id: { in: ids } }, select: { id: true, name: true } });
    return new Map(people.map(p => [p.id, p.name]));
}

/** Whether a subject of the meeting has a linked document, a withdrawn one included. */
export async function meetingHasDocument(cityId: string, meetingId: string): Promise<boolean> {
    return await prisma.decision.count({ where: { pdfUrl: { not: null }, subject: { cityId, councilMeetingId: meetingId } } }) > 0;
}

/** The votes that the office named, and the subjects it entered. */
interface EntryVotes { subjectIds: string[]; votes: Array<{ subjectId: string; personId: string; voteType: VoteType }> }

async function replaceEntryVotesInTx(tx: Prisma.TransactionClient, { subjectIds, votes }: EntryVotes): Promise<void> {
    if (subjectIds.length === 0) return;
    await tx.subjectVote.deleteMany({ where: { subjectId: { in: subjectIds }, source: DataSource.manual } });
    if (votes.length) await tx.subjectVote.createMany({ data: votes.map(v => ({ subjectId: v.subjectId, personId: v.personId, voteType: v.voteType, source: DataSource.manual })) });
}

/** Replace only the votes that the office named, for a meeting whose other rows the derivation must not write. */
export async function replaceEntryVotes(entryVotes: EntryVotes): Promise<void> {
    await prisma.$transaction(tx => replaceEntryVotesInTx(tx, entryVotes));
}

/**
 * Replace the meeting's decision-sourced derived rows — per subject and per
 * meeting — and the votes that the office named, in one transaction.
 */
export async function replaceDerivedRows(
    meeting: { cityId: string; meetingId: string },
    subjectIds: string[],
    attendance: Array<{ subjectId: string; personId: string; status: AttendanceStatus }>,
    votes: Array<{ subjectId: string; personId: string; voteType: VoteType }>,
    rollCall: Array<{ personId: string; status: AttendanceStatus }>,
    events: EventRow[],
    taskId: string | null,
    entryVotes: EntryVotes,
): Promise<void> {
    const { cityId, meetingId } = meeting;
    await prisma.$transaction(async tx => {
        await tx.subjectAttendance.deleteMany({ where: { subjectId: { in: subjectIds }, source: DataSource.decision } });
        await tx.subjectVote.deleteMany({ where: { subjectId: { in: subjectIds }, source: DataSource.decision } });
        await tx.meetingAttendance.deleteMany({ where: { cityId, councilMeetingId: meetingId, source: DataSource.decision } });
        await tx.attendanceEvent.deleteMany({ where: { cityId, councilMeetingId: meetingId, source: DataSource.decision } });
        if (attendance.length) await tx.subjectAttendance.createMany({ data: attendance.map(a => ({ ...a, source: DataSource.decision, taskId })) });
        await replaceEntryVotesInTx(tx, entryVotes);
        if (votes.length) await tx.subjectVote.createMany({ data: votes.map(v => ({ ...v, source: DataSource.decision, taskId })) });
        if (rollCall.length) await tx.meetingAttendance.createMany({ data: rollCall.map(r => ({ cityId, councilMeetingId: meetingId, personId: r.personId, status: r.status, source: DataSource.decision, taskId })) });
        if (events.length) await tx.attendanceEvent.createMany({ data: events.map(e => ({
            id: e.id, cityId, councilMeetingId: meetingId, personId: e.personId, kind: e.kind, anchorKind: e.anchorKind,
            anchorAgendaItemIndex: e.anchorAgendaItemIndex, anchorNonAgendaReason: e.anchorNonAgendaReason, anchorDecisionNumber: e.anchorDecisionNumber,
            anchorSubjectId: e.anchorSubjectId, anchorPhase: e.anchorPhase, timing: e.timing, rawText: e.rawText,
            reportingDocuments: e.reportingDocuments, totalDocuments: e.totalDocuments, source: DataSource.decision, taskId,
        })) });
    });
}

/** What the documents of an administrative body state, and how; null when nothing is recorded. Ungated: the caller checks rights. */
export async function getDecisionConventionsOfBody(administrativeBodyId: string): Promise<DecisionConventions | null> {
    const body = await prisma.administrativeBody.findUnique({ where: { id: administrativeBodyId }, select: { decisionConventions: true } });
    return parseDecisionConventions(body?.decisionConventions);
}

/** Every meeting of an administrative body, newest first. Ungated: the caller checks rights. */
export async function getMeetingsOfBody(administrativeBodyId: string): Promise<{ cityId: string; id: string }[]> {
    return prisma.councilMeeting.findMany({
        where: { administrativeBodyId },
        select: { cityId: true, id: true },
        orderBy: { dateTime: 'desc' },
    });
}
