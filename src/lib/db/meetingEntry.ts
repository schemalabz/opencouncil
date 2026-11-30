import 'server-only';
import { DataSource, Prisma } from '@prisma/client';
import prisma from './prisma';
import { canEnterItem, decisionEntrySelect, documentNumberOf, documentNumberSelect, holdsEntry, isOnlyEntry, readingText } from '@/lib/decisions/entry';
import { loadDiscussionOrder } from '@/lib/derivation/load';
import { itemAfter, statusAtStart } from '@/lib/derivation/placeEvents';
import { rederiveMeetingQuietly } from '@/lib/derivation/rederive';
import { isRecordSubject } from '@/lib/utils/subjects';
import { parseEntryPicks, type AttendanceEntry, type EntryResult, type SavedItem } from '@/lib/zod-schemas/meetingEntry';

/**
 * The back office's entry of its Draft Minutes (Πρόχειρο Πρακτικό, issue 1029).
 *
 * The entry writes the models the app already has, each with a mark that
 * the office entered it: an out-of-agenda item is a `Subject` (`addedByOffice`), a
 * changed title (`titleSetByOffice`) or a withdrawn or no-decision mark
 * (`withdrawnOrNoDecisionSetByOffice`) stays on the `Subject`, the decision number, the
 * «Περίληψη», the result phrase and the parties and members it names
 * (`entryPicks`) are a `Decision` (`enteredByOffice`, and `decisionNumberSetByOffice` for a typed number), and the roll call `MeetingAttendance` rows of source
 * `manual`, and an arrival or a departure an `AttendanceEvent` of source `manual`.
 * The derivation writes the `SubjectVote` rows of the members that the picks name.
 * The user ids beside the marks say who, and are empty once the account is deleted.
 * Every write that the derivation reads then derives the meeting again, so the
 * rows and the Πίνακας follow. A title alone is not read by it.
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
 * Whether a summarize of the meeting has started, and did not fail and was not stopped: from then on
 * the office only renames the out-of-agenda items. A summarize in flight counts,
 * because its request was built without an item the office would add now.
 */
async function hasSummarized(cityId: string, meetingId: string): Promise<boolean> {
    const count = await prisma.taskStatus.count({ where: { cityId, councilMeetingId: meetingId, type: 'summarize', status: { notIn: ['failed', 'cancelled'] } } });
    return count > 0;
}

const entrySubjectSelect = {
    id: true, name: true, agendaItemIndex: true, nonAgendaReason: true, agendaItemTitle: true, withdrawn: true, noDecision: true,
    addedByOffice: true, withdrawnOrNoDecisionSetByOffice: true,
} satisfies Prisma.SubjectSelect;

async function subjectOfMeeting(cityId: string, meetingId: string, subjectId: string) {
    const subject = await prisma.subject.findFirst({ where: { id: subjectId, cityId, councilMeetingId: meetingId }, select: entrySubjectSelect });
    if (!subject) throw new MeetingEntryError('subjectNotInMeeting');
    return subject;
}

/** What the office has entered so far, for the decisions page. */
export async function getMeetingEntry(cityId: string, meetingId: string) {
    const [meeting, rollCall, events, entered, summarized, { items: discussionOrder, known: discussionOrderKnown, byNumbers: orderByNumbers }] = await Promise.all([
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
        prisma.decision.findMany({
            where: { enteredByOffice: true, subject: { cityId, councilMeetingId: meetingId } },
            select: { subjectId: true, entryPicks: true },
        }),
        hasSummarized(cityId, meetingId),
        loadDiscussionOrder(cityId, meetingId),
    ]);
    const changes = events.map(e => ({ id: e.id, personId: e.personId, kind: e.kind, subjectId: e.anchorSubjectId }));
    const atStart = statusAtStart(discussionOrder, changes);
    return {
        protocolNumber: meeting.decisionsTableProtocolNumber,
        noOutOfAgendaItems: meeting.noOutOfAgendaItems,
        summarized,
        /** The marks at the start as the derivation has them now, not as they were at the save. */
        rollCall: rollCall.map(r => ({ ...r, status: atStart.get(r.personId) ?? r.status })),
        changes,
        /** The items in the order that the derivation uses, the withdrawn ones included. */
        discussionOrder,
        /** False while the transcript or the decision numbers can still change that order. */
        discussionOrderKnown,
        /** The decision numbers give the order, so an item with no number has an assumed place in it. */
        orderByNumbers,
        /** The parties and members the office named with a vote, by subject. */
        picks: Object.fromEntries(entered.map(d => [d.subjectId, parseEntryPicks(d.entryPicks)])),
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

/** The sentence the minutes print for a stated change. */
const changeSentence = (kind: 'ARRIVAL' | 'DEPARTURE', title: string) => (kind === 'ARRIVAL' ? `Προσήλθε κατά το θέμα «${title}»` : `Αποχώρησε πριν από το θέμα «${title}»`);

/**
 * The attendance of the meeting as the office entered it: the opening roll call,
 * and each arrival and departure at the item where it takes effect. An arrival
 * makes the member present from that item on, a departure absent from it on; the
 * derivation places each by the subject itself, in the order of discussion.
 *
 * The save replaces the office's previous attendance in one transaction, so a
 * failure leaves it whole. It outranks the pages' roll call. A change that lost its
 * item goes too: the form cannot show it, so the office could not remove it.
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
        prisma.attendanceEvent.deleteMany({ where: ofMeeting }),
        prisma.attendanceEvent.createMany({
            data: attendance.changes.map((change, index) => ({
                ...ofMeeting, personId: change.personId, kind: change.kind,
                anchorKind: 'SUBJECT' as const, anchorSubjectId: change.subjectId, timing: 'DURING' as const,
                rawText: changeSentence(change.kind, titleOf.get(change.subjectId)!),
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
            const own = await tx.subject.count({ where: { cityId, councilMeetingId: meetingId, nonAgendaReason: 'outOfAgenda', addedByOffice: true } });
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
                nonAgendaReason: 'outOfAgenda', addedByOffice: true, titleSetByOffice: true, createdById: userId, editedById: userId,
            },
            select: { id: true },
        }),
        prisma.councilMeeting.update({ where: { cityId_id: { cityId, id: meetingId } }, data: { noOutOfAgendaItems: false } }),
    ]);
    await rederiveMeetingQuietly(cityId, meetingId);
    return subject;
}

/**
 * Removes an out-of-agenda item the office added, with its decision and votes. Only
 * before a summarize.
 *
 * The arrivals and departures that the office entered at the item go to the next item
 * in the discussion order, as those at a withdrawn item do: the member who came at it
 * was there for the items after it. After the last item they have no effect, and they
 * go. The marks at the start of these members are written as they were, because the
 * changes can stop showing them: who left at the item and came back at the next one
 * then has both changes at one item.
 */
export async function removeOutOfAgendaItem(cityId: string, meetingId: string, subjectId: string) {
    if (await hasSummarized(cityId, meetingId)) throw new MeetingEntryError('summarizeRan');
    const subject = await subjectOfMeeting(cityId, meetingId, subjectId);
    if (subject.nonAgendaReason !== 'outOfAgenda' || !subject.addedByOffice) throw new MeetingEntryError('notAnOfficeItem');
    const { discussionOrder, changes, rollCall } = await getMeetingEntry(cityId, meetingId);
    const nextId = itemAfter(discussionOrder, subject.id);
    const next = nextId ? await subjectOfMeeting(cityId, meetingId, nextId) : null;
    const moved = changes.filter(change => change.subjectId === subject.id);
    const movedPeople = new Set(moved.map(change => change.personId));
    await prisma.$transaction([
        ...rollCall.filter(row => movedPeople.has(row.personId)).map(row => prisma.meetingAttendance.updateMany({
            where: { cityId, councilMeetingId: meetingId, source: DataSource.manual, personId: row.personId }, data: { status: row.status },
        })),
        ...moved.map(change => (next
            ? prisma.attendanceEvent.update({ where: { id: change.id }, data: { anchorSubjectId: next.id, rawText: changeSentence(change.kind, next.agendaItemTitle ?? next.name) } })
            : prisma.attendanceEvent.delete({ where: { id: change.id } }))),
        prisma.subject.delete({ where: { id: subject.id } }),
    ]);
    await rederiveMeetingQuietly(cityId, meetingId);
}

/** What a title that the office wrote changes on the subject; null when the item has this title already. */
function titleChange(subject: { name: string; agendaItemTitle: string | null }, title: string) {
    return title === (subject.agendaItemTitle ?? subject.name) ? null : { agendaItemTitle: title, titleSetByOffice: true };
}

/**
 * The title of an item alone, also of an item whose decision came from a
 * document only: the title comes from the agenda, not from the document. The
 * decision, the votes and the attendance are not touched.
 */
export async function saveItemTitle(cityId: string, meetingId: string, userId: string, subjectId: string, title: string) {
    const subject = await subjectOfMeeting(cityId, meetingId, subjectId);
    if (!isRecordSubject(subject)) throw new MeetingEntryError('notARecordSubject');
    const change = titleChange(subject, title);
    if (change) await prisma.subject.update({ where: { id: subject.id }, data: { ...change, editedById: userId } });
}

/**
 * One item as the office entered it: its title, its withdrawn mark, and, unless
 * withdrawn, its decision number, «Περίληψη», result and the parties and members
 * it named with a vote other than FOR. An item the body took no decision on
 * (`result: 'none'`) keeps its «Περίληψη» and has no number and no votes.
 *
 * The office fills an item that is empty and changes an item it entered, or
 * marked withdrawn, also with a document linked. An item whose decision came from
 * a document only is the document's: the save refuses (`canEnterItem`), and the
 * office changes its title alone (`saveItemTitle`).
 *
 * An empty number leaves the item the number of its linked document, now or
 * later. The form shows that number, so a save that gives it back unchanged
 * does not make it the office's.
 *
 * A party pick names every member of the party who was present at that item, by
 * the roll call and the arrivals and departures the office entered. A
 * member picked by name overrides the party's vote. The entry stores the
 * picks, and each derivation finds the members (`expandPicks`). A withdrawn item
 * has no decision.
 */
export async function saveItemEntry(
    cityId: string, meetingId: string, userId: string,
    entry: SavedItem,
) {
    const subject = await subjectOfMeeting(cityId, meetingId, entry.subjectId);
    if (!isRecordSubject(subject)) throw new MeetingEntryError('notARecordSubject');
    const newTitle = entry.title === null ? null : titleChange(subject, entry.title);
    const noDecision = !entry.withdrawn && entry.result === 'none';
    const markChanged = entry.withdrawn !== subject.withdrawn || noDecision !== subject.noDecision;
    // The mark that the office saves is its own, also over the withdrawn mark of a task: the two can say different things (`withdrawnMeaning`).
    const markSetByOffice = entry.withdrawn || noDecision;
    // Everything that can refuse runs before the first write, so a refusal leaves
    // the item as it was.
    const existing = await prisma.decision.findUnique({ where: { subjectId: subject.id }, select: { ...decisionEntrySelect, ...documentNumberSelect } });
    if (!canEnterItem(subject, existing)) throw new MeetingEntryError('fromDocument');
    const picks = entry.withdrawn || noDecision ? [] : entry.picks;
    await assertPeopleOfCity(cityId, picks.flatMap(p => (p.kind === 'person' ? [p.personId] : [])));
    await assertPartiesOfCity(cityId, picks.flatMap(p => (p.kind === 'party' ? [p.partyId] : [])));

    await prisma.$transaction(async tx => {
        await tx.subject.update({
            where: { id: subject.id },
            data: {
                ...newTitle,
                withdrawn: entry.withdrawn,
                noDecision,
                withdrawnOrNoDecisionSetByOffice: markSetByOffice,
                ...(newTitle || markChanged || markSetByOffice !== subject.withdrawnOrNoDecisionSetByOffice ? { editedById: userId } : {}),
            },
        });
        // The votes of the subject go: the next derivation writes them from the entry.
        await tx.subjectVote.deleteMany({ where: { subjectId: subject.id, source: { in: [DataSource.manual, DataSource.decision] } } });
        if (entry.withdrawn) {
            await clearEntry(tx, subject.id);
            return;
        }
        const linked = existing?.pdfUrl != null ? existing : null;
        const givenNumber = entry.result === 'none' ? null : entry.decisionNumber;
        const givenBack = linked !== null && !linked.decisionNumberSetByOffice && givenNumber === linked.decisionNumber;
        const entered = {
            decisionNumber: givenNumber ?? (linked ? documentNumberOf(linked) : null),
            decisionNumberSetByOffice: givenNumber !== null && !givenBack,
            voteResultPhrase: entry.result === 'none' ? null : RESULT_PHRASE[entry.result],
            summary: entry.summary, entryPicks: picks.length > 0 ? picks : Prisma.DbNull, enteredByOffice: true, enteredById: userId,
        };
        await tx.decision.upsert({
            where: { subjectId: subject.id },
            create: { subjectId: subject.id, pdfUrl: null, ...entered },
            update: entered,
        });
    });
    await rederiveMeetingQuietly(cityId, meetingId);
}

/**
 * «Αναίρεση καταχώρισης»: the item goes back to what it was before the office
 * entered it. The title the office wrote stays. With a document linked in the
 * meantime, the row shows what the document states. A withdrawn mark that a task
 * had set before the office saved its own does not come back: the item then waits
 * for a decision.
 */
export async function clearItemEntry(cityId: string, meetingId: string, userId: string, subjectId: string) {
    const subject = await subjectOfMeeting(cityId, meetingId, subjectId);
    const decision = await prisma.decision.findUnique({ where: { subjectId: subject.id }, select: { enteredByOffice: true } });
    // Nothing of the office's to take back: a mark that a task wrote, and a
    // decision that came from a document, are not the office's.
    if (!holdsEntry(subject, decision)) throw new MeetingEntryError('fromDocument');
    await prisma.$transaction(async tx => {
        // The office said that the item is neither withdrawn nor without a
        // decision, so a re-run of a task does not mark, prune or replace it.
        await tx.subject.update({ where: { id: subject.id }, data: { withdrawn: false, noDecision: false, withdrawnOrNoDecisionSetByOffice: true, editedById: userId } });
        await tx.subjectVote.deleteMany({ where: { subjectId: subject.id, source: { in: [DataSource.manual, DataSource.decision] } } });
        await clearEntry(tx, subject.id);
    });
    await rederiveMeetingQuietly(cityId, meetingId);
}

/**
 * The entry of a decision taken back. A decision with no document goes. One with
 * a document gets back what the document states: the poll kept the document's
 * summary and phrase in its reading while the entry held the columns, and its
 * number is `documentNumberOf`.
 */
async function clearEntry(tx: Prisma.TransactionClient, subjectId: string) {
    const decision = await tx.decision.findUnique({ where: { subjectId }, select: { id: true, ...decisionEntrySelect, ...documentNumberSelect } });
    if (!decision?.enteredByOffice) return;
    if (isOnlyEntry(decision)) {
        await tx.decision.delete({ where: { id: decision.id } });
        return;
    }
    await tx.decision.update({
        where: { id: decision.id },
        data: {
            enteredByOffice: false, enteredById: null, entryPicks: Prisma.DbNull,
            decisionNumber: documentNumberOf(decision), decisionNumberSetByOffice: false,
            summary: readingText(decision.extraction, 'summary'), voteResultPhrase: readingText(decision.extraction, 'voteResult'),
        },
    });
}

async function assertPeopleOfCity(cityId: string, personIds: string[]) {
    if (personIds.length === 0) return;
    const found = await prisma.person.count({ where: { cityId, id: { in: [...new Set(personIds)] } } });
    if (found !== new Set(personIds).size) throw new MeetingEntryError('personNotInCity');
}

/** The picks are JSON with no foreign key, so a party of another city is refused here. */
async function assertPartiesOfCity(cityId: string, partyIds: string[]) {
    if (partyIds.length === 0) return;
    const found = await prisma.party.count({ where: { cityId, id: { in: [...new Set(partyIds)] } } });
    if (found !== new Set(partyIds).size) throw new MeetingEntryError('invalid');
}
