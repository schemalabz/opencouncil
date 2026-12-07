import 'server-only';
import { DataSource, Prisma, type VoteType } from '@prisma/client';
import prisma from './prisma';
import { explainMeeting } from '@/lib/derivation/persist';
import { rederiveMeetingQuietly } from '@/lib/derivation/rederive';
import { getActivePartyRole, isRoleActiveAt } from '@/lib/utils/roles';
import { isRecordSubject } from '@/lib/utils/subjects';
import type { AttendanceEntry, EntryPick, EntryResult, SavedItem } from '@/lib/zod-schemas/meetingEntry';

/**
 * The back office's entry of its Draft Minutes (Πρόχειρο Πρακτικό, issue 1029).
 *
 * The entry writes the models the app already has, each with a marker of the
 * person: an out-of-agenda item is a `Subject` (`createdById`), a changed title or
 * withdrawn mark stays on the `Subject` (`editedById`), the decision number, the
 * «Περίληψη» and the result phrase are a `Decision` (`enteredById`), the named
 * votes are `SubjectVote` rows and the roll call `MeetingAttendance` rows of source
 * `manual`, and an arrival or a departure an `AttendanceEvent` of source `manual`.
 * Every write then derives the meeting again, so the rows and the Πίνακας follow.
 * A derivation that fails is logged and not thrown: the write stands, and a
 * "save failed" for a saved entry would make the office enter it twice.
 *
 * The callers authorize: the Server Actions gate on the city.
 */

export type MeetingEntryErrorCode =
    | 'subjectNotInMeeting' | 'notARecordSubject' | 'notAnOfficeItem' | 'summarizeRan' | 'outOfAgendaItemsExist' | 'personNotInCity'
    /** The value came from a decision document: the office fills what is empty and changes what it entered. */
    | 'fromDocument'
    | 'invalid';

export class MeetingEntryError extends Error {
    constructor(readonly code: MeetingEntryErrorCode) {
        super(code);
        this.name = 'MeetingEntryError';
    }
}

/** The phrase a page would print for the result the office chose. The derivation reads it as a page's phrase. */
const RESULT_PHRASE: Record<Exclude<EntryResult, 'none'>, string> = { unanimous: 'Ομόφωνα', majority: 'Κατά πλειοψηφία' };

/**
 * Whether a summarize of the meeting has started, and not failed: from then on
 * the office only renames the out-of-agenda items. A summarize in flight counts,
 * because its request was built without an item the office would add now.
 */
async function hasSummarized(cityId: string, meetingId: string): Promise<boolean> {
    const count = await prisma.taskStatus.count({ where: { cityId, councilMeetingId: meetingId, type: 'summarize', status: { not: 'failed' } } });
    return count > 0;
}

const entrySubjectSelect = {
    id: true, name: true, agendaItemIndex: true, nonAgendaReason: true, agendaItemTitle: true, withdrawn: true, noDecision: true,
    createdById: true, editedById: true,
} satisfies Prisma.SubjectSelect;

async function subjectOfMeeting(cityId: string, meetingId: string, subjectId: string) {
    const subject = await prisma.subject.findFirst({ where: { id: subjectId, cityId, councilMeetingId: meetingId }, select: entrySubjectSelect });
    if (!subject) throw new MeetingEntryError('subjectNotInMeeting');
    return subject;
}

/** What the office has entered so far, for the decisions page. */
export async function getMeetingEntry(cityId: string, meetingId: string) {
    const [meeting, rollCall, changes, votes, summarized] = await Promise.all([
        prisma.councilMeeting.findUniqueOrThrow({
            where: { cityId_id: { cityId, id: meetingId } },
            select: { decisionsTableProtocolNumber: true, noOutOfAgendaItems: true },
        }),
        prisma.meetingAttendance.findMany({
            where: { cityId, councilMeetingId: meetingId, source: DataSource.manual },
            select: { personId: true, status: true },
        }),
        prisma.attendanceEvent.findMany({
            where: { cityId, councilMeetingId: meetingId, source: DataSource.manual },
            select: { id: true, personId: true, kind: true, anchorSubjectId: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        prisma.subjectVote.findMany({
            where: { source: DataSource.manual, subject: { cityId, councilMeetingId: meetingId } },
            select: { subjectId: true, personId: true, voteType: true },
        }),
        hasSummarized(cityId, meetingId),
    ]);
    return {
        protocolNumber: meeting.decisionsTableProtocolNumber,
        noOutOfAgendaItems: meeting.noOutOfAgendaItems,
        summarized,
        rollCall,
        changes: changes.map(c => ({ id: c.id, personId: c.personId, kind: c.kind, subjectId: c.anchorSubjectId })),
        /** The members the office named with a vote, by subject. */
        namedVotes: votes,
    };
}
export type MeetingEntry = Awaited<ReturnType<typeof getMeetingEntry>>;

/**
 * The office enters the attendance of a meeting that has none, and changes the
 * attendance it entered. Once a decision document gave the roll call and the
 * office entered none, the attendance is the document's.
 */
async function assertAttendanceIsTheOffices(cityId: string, meetingId: string) {
    const [own, fromDocument] = await Promise.all([
        prisma.meetingAttendance.count({ where: { cityId, councilMeetingId: meetingId, source: DataSource.manual } }),
        prisma.meetingAttendance.count({ where: { cityId, councilMeetingId: meetingId, source: DataSource.decision } }),
    ]);
    if (own === 0 && fromDocument > 0) throw new MeetingEntryError('fromDocument');
}

/**
 * The attendance of the meeting as the office entered it: the opening roll call,
 * and each arrival and departure at the item where it takes effect. An arrival
 * makes the member present from that item on, a departure absent from it on; the
 * derivation places each by the subject itself, in the order of discussion.
 *
 * The save replaces the office's previous attendance in one transaction, so a
 * failure leaves it whole. It outranks the pages' roll call. A change whose item
 * a later processAgenda removed has no item to show, and stays as it is.
 */
export async function saveAttendance(cityId: string, meetingId: string, userId: string, attendance: AttendanceEntry) {
    await assertAttendanceIsTheOffices(cityId, meetingId);
    await assertPeopleOfCity(cityId, [...attendance.rollCall.map(r => r.personId), ...attendance.changes.map(c => c.personId)]);
    const subjects = await prisma.subject.findMany({
        where: { cityId, councilMeetingId: meetingId, id: { in: attendance.changes.map(c => c.subjectId) } },
        select: { id: true, name: true, agendaItemTitle: true },
    });
    const titleOf = new Map(subjects.map(s => [s.id, s.agendaItemTitle ?? s.name]));
    if (attendance.changes.some(c => !titleOf.has(c.subjectId))) throw new MeetingEntryError('subjectNotInMeeting');
    const ofMeeting = { cityId, councilMeetingId: meetingId, source: DataSource.manual };
    // The rows of one createMany share a timestamp: a millisecond apart keeps the order the office gave.
    const now = Date.now();
    await prisma.$transaction([
        prisma.meetingAttendance.deleteMany({ where: ofMeeting }),
        prisma.meetingAttendance.createMany({
            data: attendance.rollCall.map(r => ({ ...ofMeeting, personId: r.personId, status: r.status, createdById: userId })),
        }),
        prisma.attendanceEvent.deleteMany({ where: { ...ofMeeting, anchorSubjectId: { not: null } } }),
        prisma.attendanceEvent.createMany({
            data: attendance.changes.map((change, index) => ({
                ...ofMeeting, personId: change.personId, kind: change.kind,
                anchorKind: 'SUBJECT' as const, anchorSubjectId: change.subjectId, timing: 'DURING' as const,
                // The sentence the minutes print for a stated change.
                rawText: change.kind === 'ARRIVAL' ? `Προσήλθε κατά το θέμα «${titleOf.get(change.subjectId)}»` : `Αποχώρησε πριν από το θέμα «${titleOf.get(change.subjectId)}»`,
                createdById: userId, createdAt: new Date(now + index),
            })),
        }),
    ]);
    await rederiveMeetingQuietly(cityId, meetingId);
}

export async function setDecisionsTableProtocolNumber(cityId: string, meetingId: string, protocolNumber: string | null) {
    await prisma.councilMeeting.update({ where: { cityId_id: { cityId, id: meetingId } }, data: { decisionsTableProtocolNumber: protocolNumber } });
}

/**
 * The office states that the meeting took up no item out of the agenda. It closes
 * the list, as its own items do; only before a summarize, which reads the list.
 */
export async function setNoOutOfAgendaItems(cityId: string, meetingId: string, value: boolean) {
    if (await hasSummarized(cityId, meetingId)) throw new MeetingEntryError('summarizeRan');
    await prisma.$transaction(async tx => {
        if (value) {
            const own = await tx.subject.count({ where: { cityId, councilMeetingId: meetingId, nonAgendaReason: 'outOfAgenda', createdById: { not: null } } });
            if (own > 0) throw new MeetingEntryError('outOfAgendaItemsExist');
        }
        await tx.councilMeeting.update({ where: { cityId_id: { cityId, id: meetingId } }, data: { noOutOfAgendaItems: value } });
    });
}

/**
 * An out-of-agenda item the office adds: a regular subject, marked as the
 * office's. Summarize later assigns the discussion to it and writes its
 * description, as for an agenda item. Only before a summarize: after one, the
 * items it found are the list, and the office renames them.
 */
export async function addOutOfAgendaItem(cityId: string, meetingId: string, userId: string, title: string) {
    if (await hasSummarized(cityId, meetingId)) throw new MeetingEntryError('summarizeRan');
    const [subject] = await prisma.$transaction([
        prisma.subject.create({
            data: {
                cityId, councilMeetingId: meetingId, name: title, agendaItemTitle: title, description: '',
                nonAgendaReason: 'outOfAgenda', createdById: userId, editedById: userId,
            },
            select: { id: true },
        }),
        prisma.councilMeeting.update({ where: { cityId_id: { cityId, id: meetingId } }, data: { noOutOfAgendaItems: false } }),
    ]);
    await rederiveMeetingQuietly(cityId, meetingId);
    return subject;
}

/** Removes an out-of-agenda item the office added, with its decision and votes. Only before a summarize. */
export async function removeOutOfAgendaItem(cityId: string, meetingId: string, subjectId: string) {
    if (await hasSummarized(cityId, meetingId)) throw new MeetingEntryError('summarizeRan');
    const subject = await subjectOfMeeting(cityId, meetingId, subjectId);
    if (subject.nonAgendaReason !== 'outOfAgenda' || subject.createdById === null) throw new MeetingEntryError('notAnOfficeItem');
    // The arrivals and departures the office anchored to the item go with it:
    // the relation would keep them, anchored nowhere.
    await prisma.$transaction([
        prisma.attendanceEvent.deleteMany({ where: { cityId, councilMeetingId: meetingId, anchorSubjectId: subject.id, source: DataSource.manual } }),
        prisma.subject.delete({ where: { id: subject.id } }),
    ]);
    await rederiveMeetingQuietly(cityId, meetingId);
}

/**
 * One item as the office entered it: its title, its withdrawn mark, and, unless
 * withdrawn, its decision number, «Περίληψη», result and the parties and members
 * it named with a vote other than FOR. An item the body took no decision on
 * (`result: 'none'`) keeps its «Περίληψη» and has no number and no votes.
 *
 * The office fills an item that is empty and changes an item it entered. An item
 * whose decision came from a document only is the document's: the save refuses.
 *
 * A party pick names every member of the party who was present at that item, by
 * the roll call and the arrivals and departures the office entered (G5). A
 * member picked by name overrides the party's vote (G6). A withdrawn item has no
 * decision (G13).
 */
export async function saveItemEntry(
    cityId: string, meetingId: string, userId: string,
    entry: SavedItem,
) {
    const subject = await subjectOfMeeting(cityId, meetingId, entry.subjectId);
    if (!isRecordSubject(subject)) throw new MeetingEntryError('notARecordSubject');
    const currentTitle = subject.agendaItemTitle ?? subject.name;
    const titleChanged = entry.title !== null && entry.title !== currentTitle;
    const noDecision = !entry.withdrawn && entry.result === 'none';
    const edited = titleChanged || entry.withdrawn !== subject.withdrawn || noDecision !== subject.noDecision;
    // Everything that can refuse runs before the first write, so a refusal leaves
    // the item as it was. Presence comes from the derivation as it stands: a new
    // decision number could move the item in a body that orders by numbers, and
    // the next save of the item uses that order.
    const existing = await prisma.decision.findUnique({ where: { subjectId: subject.id }, select: { enteredById: true, pdfUrl: true } });
    if (existing && existing.enteredById === null && existing.pdfUrl !== null) throw new MeetingEntryError('fromDocument');
    const votes = entry.withdrawn || noDecision ? [] : await expandPicks(cityId, meetingId, subject.id, entry.picks);

    await prisma.$transaction(async tx => {
        await tx.subject.update({
            where: { id: subject.id },
            data: {
                ...(titleChanged ? { agendaItemTitle: entry.title } : {}),
                withdrawn: entry.withdrawn,
                noDecision,
                ...(edited ? { editedById: userId } : {}),
            },
        });
        // The office's named votes replace its earlier ones. The derived rows of
        // the subject go too: the next derivation writes them from the entry.
        await tx.subjectVote.deleteMany({ where: { subjectId: subject.id, source: { in: [DataSource.manual, DataSource.decision] } } });
        if (entry.withdrawn) {
            await clearEntry(tx, subject.id);
            return;
        }
        const entered = entry.result === 'none'
            ? { decisionNumber: null, summary: entry.summary, voteResultPhrase: null, enteredById: userId }
            : { decisionNumber: entry.decisionNumber, summary: entry.summary, voteResultPhrase: RESULT_PHRASE[entry.result], enteredById: userId };
        await tx.decision.upsert({
            where: { subjectId: subject.id },
            create: { subjectId: subject.id, pdfUrl: null, ...entered },
            update: entered,
        });
        if (votes.length > 0) {
            await tx.subjectVote.createMany({
                data: votes.map(v => ({ subjectId: subject.id, personId: v.personId, voteType: v.voteType, source: DataSource.manual, createdById: userId })),
            });
        }
    });
    await rederiveMeetingQuietly(cityId, meetingId);
}

/**
 * «Αναίρεση καταχώρισης»: the item goes back to what it was before the office
 * entered it. The title the office wrote stays. With a document linked in the
 * meantime, the row shows what the document states.
 */
export async function clearItemEntry(cityId: string, meetingId: string, userId: string, subjectId: string) {
    const subject = await subjectOfMeeting(cityId, meetingId, subjectId);
    const decision = await prisma.decision.findUnique({ where: { subjectId: subject.id }, select: { enteredById: true } });
    // Nothing of the office's to take back: a mark that a task wrote, and a
    // decision that came from a document, are not the office's.
    const marked = (subject.withdrawn || subject.noDecision) && subject.editedById !== null;
    if (!decision?.enteredById && !marked) throw new MeetingEntryError('fromDocument');
    await prisma.$transaction(async tx => {
        await tx.subject.update({ where: { id: subject.id }, data: { withdrawn: false, noDecision: false, editedById: userId } });
        await tx.subjectVote.deleteMany({ where: { subjectId: subject.id, source: { in: [DataSource.manual, DataSource.decision] } } });
        await clearEntry(tx, subject.id);
    });
    await rederiveMeetingQuietly(cityId, meetingId);
}

/**
 * The entry of a decision taken back. A decision with no document goes. One with
 * a document gets back what the document states: the poll kept the document's
 * number, summary and phrase in its reading while the entry held the columns.
 */
async function clearEntry(tx: Prisma.TransactionClient, subjectId: string) {
    const decision = await tx.decision.findUnique({ where: { subjectId }, select: { id: true, enteredById: true, pdfUrl: true, extraction: true } });
    if (!decision?.enteredById) return;
    if (decision.pdfUrl === null && decision.extraction === null) {
        await tx.decision.delete({ where: { id: decision.id } });
        return;
    }
    const reading = decision.extraction !== null && typeof decision.extraction === 'object' && !Array.isArray(decision.extraction)
        ? decision.extraction as Record<string, unknown> : {};
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
    await tx.decision.update({
        where: { id: decision.id },
        data: { enteredById: null, decisionNumber: text(reading.decisionNumber), summary: text(reading.summary), voteResultPhrase: text(reading.voteResult) },
    });
}

/**
 * The members each pick names. A party is the members of the party present at
 * the item; with no presence known (no roll call yet), the members of the party
 * on the body at the meeting's date. A member named on their own wins over their
 * party.
 */
async function expandPicks(cityId: string, meetingId: string, subjectId: string, picks: EntryPick[]): Promise<Array<{ personId: string; voteType: VoteType }>> {
    const byPerson = new Map<string, VoteType>();
    const partyPicks = picks.filter(p => p.kind === 'party');
    if (partyPicks.length > 0) {
        const [meeting, people, derivation] = await Promise.all([
            prisma.councilMeeting.findUniqueOrThrow({ where: { cityId_id: { cityId, id: meetingId } }, select: { dateTime: true, administrativeBodyId: true } }),
            prisma.person.findMany({ where: { cityId }, select: { id: true, roles: true } }),
            explainMeeting(cityId, meetingId),
        ]);
        const present = derivation.attendance.filter(a => a.subjectId === subjectId && a.status === 'PRESENT').map(a => a.personId);
        const bodyMembers = people
            .filter(p => p.roles.some(r => r.administrativeBodyId === meeting.administrativeBodyId && isRoleActiveAt(r, meeting.dateTime)))
            .map(p => p.id);
        const pool = new Set(present.length > 0 ? present : bodyMembers);
        for (const pick of partyPicks) {
            for (const person of people) {
                if (!pool.has(person.id)) continue;
                if (getActivePartyRole(person.roles, pick.partyId, meeting.dateTime)) byPerson.set(person.id, pick.vote);
            }
        }
    }
    const personPicks = picks.filter(p => p.kind === 'person');
    await assertPeopleOfCity(cityId, personPicks.map(p => p.personId));
    for (const pick of personPicks) byPerson.set(pick.personId, pick.vote);
    return [...byPerson].map(([personId, voteType]) => ({ personId, voteType }));
}

async function assertPeopleOfCity(cityId: string, personIds: string[]) {
    if (personIds.length === 0) return;
    const found = await prisma.person.count({ where: { cityId, id: { in: [...new Set(personIds)] } } });
    if (found !== new Set(personIds).size) throw new MeetingEntryError('personNotInCity');
}
