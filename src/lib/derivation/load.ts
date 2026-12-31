import { readDerivationRows, readDiscussionOrderRows } from '@/lib/db/derivationFacts';
import { versionStatesFacts } from '@/lib/decisionReading';
import { isOnlyEntry } from '@/lib/decisions/entry';
import { partyRoleOnDate } from '@/lib/decisions/entryPicks';
import { parseEntryPicks } from '@/lib/zod-schemas/meetingEntry';
import { outForOwnVote, pageStatementsOf } from './anchors';
import { decisionOrdinal, placeOfficeChanges, officeMarks, officeStatusAtStart, rollCallAtStart, type DiscussedItem } from './placeEvents';
import { CONVENTION_FIELDS, parseDecisionConventions, type DecisionConventions, type RollCallLayout } from '@/lib/decisionConventions';
import { discussionOrderKeys, orderedMinutesSubjects, takesNoNumber } from '@/lib/minutes/builders';
import { isMayorRole, isRoleActiveAt, mayorIsMemberOf } from '@/lib/utils/roles';
import type { VoteType } from '@prisma/client';
import type { DerivationInput, DocumentFacts, EntryFacts, NameMatch, VoteTally } from './types';

const VOTE_TYPES: VoteType[] = ['FOR', 'AGAINST', 'ABSTAIN', 'PRESENT', 'DID_NOT_VOTE'];
/** «ΑΠΟΦΑΣΙΖΕΙ»: a body deciding, also printed with spaced letters («Α π ο φ α σ ί ζ ε ι»). A mayor's own decision says «ΑΠΟΦΑΣΙΖΟΥΜΕ», which does not match. */
const BODY_DECIDES = /α\s*π\s*ο\s*φ\s*α\s*σ\s*[ιί]\s*ζ\s*ε\s*ι/iu;

/**
 * The layout the stored extraction says this page printed, against the same value
 * list the body's conventions are written in — a document states a subset of them,
 * and an unrecognised value is no statement at all.
 */
/** A stored JSON value as a bag of fields, or null when it is not one. */
const asObject = (v: unknown): Record<string, unknown> | null =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

function readRollCallLayout(raw: Record<string, unknown>): RollCallLayout | null {
    const layout = asObject(raw.rollCall)?.layout;
    return typeof layout === 'string' && (CONVENTION_FIELDS.rollCallLayout as readonly string[]).includes(layout)
        ? layout as RollCallLayout : null;
}

/**
 * Whether a stored reading states what its page says: task v4 or later stored it.
 * A v3 reading stored the answer that pipeline had already inferred instead, and a
 * null or unparseable version is unread. The one definition for the derivation,
 * the poll's re-read decision, the minutes and the scripts.
 */
export function readingStatesFacts(d: { extraction: unknown; extractorVersion: string | null }): boolean {
    return d.extraction != null && versionStatesFacts(d.extractorVersion);
}

/**
 * Read a stored raw extraction into DocumentFacts.
 *
 * `rosterPersonIds` is the city's people. Every id from the extraction is
 * checked against it, the way the event path already checks its own: a person
 * deleted after the poll leaves their id in the stored JSON, and a row written
 * for them fails the foreign key inside `replaceDerivedRows`, aborting the
 * transaction — so the meeting could never be derived again. A dropped id
 * counts as an unmatched name of that document instead.
 */
export function documentFactsFromDecision(d: {
    id: string; subjectId: string; voteResultPhrase: string | null; unmatchedNames: string[]; incomplete: boolean; mayorPresent: boolean | null; extraction: unknown;
    declaredItemNumber: number | null; declaredOutOfAgenda: boolean | null; extractorVersion: string | null;
    /** The page's own decision number: a per-vote absence from a range of decisions covers this page only when the range includes it. */
    decisionNumber?: string | null;
    /** Set when the office entered this decision: the phrase and the number on the row are then the office's, and the page's own are in the reading. */
    enteredByOffice?: boolean;
}, rosterPersonIds?: ReadonlySet<string>): DocumentFacts {
    // Only a v4 reading states facts. A v3 `voteDetails` already held the FOR
    // votes the old pipeline inferred, so believing one returns invented votes as
    // `origin: 'stated'`. Emptying the extraction at read covers the rows already
    // in the database: the document counts as unread, and the meeting raises
    // NO_STORED_FACTS and keeps the rows it has. Measured on zografou/apr1_2026,
    // 11 v3 decisions: 61 stated FOR votes, no inferred vote and no issue, beside
    // a v4 meeting of the same city whose every FOR is inferred.
    const statesFacts = readingStatesFacts(d);
    const raw = statesFacts ? asObject(d.extraction) ?? {} : {};
    // An entered decision keeps the office's phrase and number on its row; what the
    // page itself says is only in the reading.
    const entered = d.enteredByOffice === true;
    const pagePhrase = entered ? (typeof raw.voteResult === 'string' ? raw.voteResult : null) : d.voteResultPhrase;
    const pageNumber = entered ? (typeof raw.decisionNumber === 'string' ? raw.decisionNumber : null) : d.decisionNumber ?? null;
    const onRoster = (personId: string) => !rosterPersonIds || rosterPersonIds.has(personId);
    const statements = pageStatementsOf(raw.attendanceChanges);
    const statedChanges = statements.statedChanges.filter(c => onRoster(c.personId));
    const perVoteAbsences = statements.perVoteAbsences.filter(a => onRoster(a.personId));
    const nameMatches: NameMatch[] | null = Array.isArray(raw.nameMatches)
        ? raw.nameMatches.flatMap(entry => {
            const m = asObject(entry);
            if (typeof m?.name !== 'string') return [];
            const personId = typeof m.personId === 'string' && onRoster(m.personId) ? m.personId : null;
            const method = m.method === 'token' || m.method === 'llm' ? m.method : null;
            return [{ name: m.name, personId, method }];
        })
        : null;
    const unmatchedNames = [...d.unmatchedNames];
    const inRoster = (personId: string) => {
        if (!rosterPersonIds || rosterPersonIds.has(personId)) return true;
        unmatchedNames.push(personId);
        return false;
    };
    const namedVotes = (Array.isArray(raw.voteDetails) ? raw.voteDetails : []).flatMap(entry => {
        const v = asObject(entry);
        const personId = v?.personId, vote = v?.vote;
        if (typeof personId !== 'string' || typeof vote !== 'string') return [];
        if (!(VOTE_TYPES as readonly string[]).includes(vote) || !inRoster(personId)) return [];
        return [{ personId, vote: vote as VoteType }];
    });
    let tally: VoteTally | null = null;
    const storedTally = asObject(raw.voteTally);
    if (storedTally) {
        tally = {};
        for (const t of VOTE_TYPES) { const v = storedTally[t]; tally[t] = typeof v === 'number' && v >= 0 ? v : null; }
    }
    // The per-decision list is the page's own ΤΑ ΜΕΛΗ after the decision text (v4); the roll call never stands in for it.
    const storedDecisionAttendance = asObject(raw.decisionAttendance);
    const statedPresent = (Array.isArray(storedDecisionAttendance?.presentIds) ? storedDecisionAttendance.presentIds : [])
        .filter((id): id is string => typeof id === 'string')
        .filter(inRoster);
    // A page that names someone under ΑΠΟΧΩΡΗΣΑΝΤΕΣ for this vote and also in
    // its members list has contradicted itself, and the reader has been seen to
    // return that column as the list (Argos 6Ι9ΑΩΨΔ-0Υ8: one name, the departed
    // one, against a roll call of 26). The departure is the more specific
    // statement; the list is not believed for that person.
    const outForThisVote = outForOwnVote({ statedChanges, perVoteAbsences }, pageNumber);
    const believedPresent = statedPresent.filter(id => !outForThisVote.has(id));
    const storedRollCall = asObject(raw.rollCall);
    const printed = (v: unknown) => (Array.isArray(v) ? v : []).filter((n): n is string => typeof n === 'string');
    const ids = (v: unknown) => printed(v).filter(inRoster);
    const rollCallPresentIds = ids(storedRollCall?.presentIds), rollCallAbsentIds = ids(storedRollCall?.absentIds);
    const warningCodes = new Set((Array.isArray(raw.warnings) ? raw.warnings : []).map(w => asObject(w)?.code));
    const storedPresidedBy = asObject(raw.presidedBy);
    const storedActingSecretary = asObject(raw.actingSecretary);
    return {
        subjectId: d.subjectId, decisionId: d.id, voteResultPhrase: pagePhrase, namedVotes, tally,
        statedDecisionNumber: pageNumber,
        // Empty means the document states no list, not that it states an empty one.
        presentIds: believedPresent.length > 0 ? believedPresent : null,
        absentIds: null,
        rollCallPresentIds: rollCallPresentIds.length + rollCallAbsentIds.length > 0 ? rollCallPresentIds : null,
        rollCallAbsentIds: rollCallPresentIds.length + rollCallAbsentIds.length > 0 ? rollCallAbsentIds : null,
        lists: {
            rollCallPresent: printed(storedRollCall?.present),
            rollCallAbsent: printed(storedRollCall?.absent),
            decisionPresent: printed(storedDecisionAttendance?.present),
        },
        statedChanges, perVoteAbsences, nameMatches,
        unmatchedNames, incomplete: d.incomplete,
        rollCallLayout: readRollCallLayout(raw), declaredItemNumber: d.declaredItemNumber, declaredOutOfAgenda: d.declaredOutOfAgenda,
        mayorPresent: d.mayorPresent,
        presidedById: typeof storedPresidedBy?.personId === 'string' ? storedPresidedBy.personId : null,
        presidedByName: typeof storedPresidedBy?.name === 'string' ? storedPresidedBy.name : null,
        actingSecretaryId: typeof storedActingSecretary?.personId === 'string' && inRoster(storedActingSecretary.personId) ? storedActingSecretary.personId : null,
        hasExtraction: statesFacts,
        statesBodyDecision: typeof raw.excerpt === 'string' && BODY_DECIDES.test(raw.excerpt),
        closingBlockCut: warningCodes.has('CLOSING_BLOCK_CUT'),
        closingReadFailed: warningCodes.has('CLOSING_READ_FAILED'),
    };
}

/**
 * The same walk the minutes make: record subjects in discussion order, the
 * withdrawn ones included. An event anchored «after item 3» is placed by
 * position, so a set or an order of its own would put rows on subjects other than
 * the ones printed.
 */
function inDiscussionOrder<T extends Parameters<typeof orderedMinutesSubjects>[0][number]>(
    subjects: T[], linkedUtterances: Parameters<typeof discussionOrderKeys>[0], conventions: DecisionConventions | null,
): T[] {
    return orderedMinutesSubjects(subjects, discussionOrderKeys(linkedUtterances), {
        byDecisionNumber: conventions?.decisionNumbersFollowDiscussion === true,
    });
}

/**
 * The discussion order that the derivation uses now, for the form of the office. `known`
 * when the transcript gives it, or a decision number of every item. Until then the place of
 * an item is an assumption: the order of the Πίνακας, or for an item that takes no number, the
 * place between its neighbours (`placeEstimated`). `byNumbers` when the numbers decide, now or
 * once all are in.
 */
export async function loadDiscussionOrder(cityId: string, meetingId: string): Promise<{ items: Array<DiscussedItem & { placeEstimated: boolean }>; known: boolean; byNumbers: boolean }> {
    const { subjects, linkedUtterances, decisionConventions } = await readDiscussionOrderRows(cityId, meetingId);
    const conventions = parseDecisionConventions(decisionConventions);
    const ordered = inDiscussionOrder(subjects, linkedUtterances, conventions);
    const byNumbers = linkedUtterances.length === 0 && conventions?.decisionNumbersFollowDiscussion === true;
    return {
        items: ordered.map(s => ({ id: s.id, withdrawn: s.withdrawn, placeEstimated: byNumbers && takesNoNumber(s) })),
        known: linkedUtterances.length > 0 || (byNumbers && ordered.every(s => !takesNoNumber(s) && decisionOrdinal(s.decision?.decisionNumber) !== null)),
        byNumbers,
    };
}

/** Everything the derivation reads, in the shape it reads it. The module reads Prisma here and in `loadDiscussionOrder` only. */
export async function loadDerivationInput(cityId: string, meetingId: string): Promise<DerivationInput> {
    const { meeting, linkedUtterances, rollCall, events, people, subjectIdsWithStoredVotes } = await readDerivationRows(cityId, meetingId);
    const conventions = parseDecisionConventions(meeting.administrativeBody?.decisionConventions);
    const withWithdrawn = inDiscussionOrder(meeting.subjects, linkedUtterances, conventions);
    const ordered = withWithdrawn.filter(s => !s.withdrawn);
    // The office saved its marks in the order known at that time; the numbers or the transcript can give another one later.
    const atStart = officeStatusAtStart(withWithdrawn, events);
    const rollCallNow = rollCallAtStart(rollCall, atStart);
    const named = new Set(rollCall.map(r => r.personId));
    const mayor = people.find(p => p.roles.some(r => isMayorRole(r) && isRoleActiveAt(r, meeting.dateTime)));
    const president = people.find(p => p.roles.some(r => r.isHead && !!r.administrativeBodyId && r.administrativeBodyId === meeting.administrativeBodyId && isRoleActiveAt(r, meeting.dateTime)));
    // The office has no flag of its own in the roster; it is the role's title on the body.
    const secretary = people.find(p => p.roles.some(r => r.name === 'Γραμματέας' && !!r.administrativeBodyId && r.administrativeBodyId === meeting.administrativeBodyId && isRoleActiveAt(r, meeting.dateTime)));
    const rosterPersonIds = new Set(people.map(p => p.id));
    return {
        cityId, meetingId,
        subjects: ordered.map(s => ({ id: s.id, name: s.name, agendaItemIndex: s.agendaItemIndex, nonAgendaReason: s.nonAgendaReason, decisionNumber: s.decision?.decisionNumber ?? null })),
        rollCall: rollCallNow,
        unnamedAtStart: [...atStart].filter(([personId]) => !named.has(personId)).map(([personId, status]) => ({ personId, status, source: 'manual' })),
        events: placeOfficeChanges(withWithdrawn, events, officeMarks(rollCallNow, atStart)), subjectIdsWithStoredVotes,
        // An entered decision is a document only once a page is linked or read.
        documents: ordered.flatMap(s => s.decision && !isOnlyEntry(s.decision) ? [documentFactsFromDecision(s.decision, rosterPersonIds)] : []),
        entries: ordered.flatMap(s => s.decision?.enteredByOffice ? [entryFacts(s.decision, s.noDecision)] : []),
        members: new Map(people.map(p => [p.id, {
            partyId: partyRoleOnDate(p.roles, meeting.dateTime)?.partyId ?? null,
            onBody: p.roles.some(r => r.administrativeBodyId === meeting.administrativeBodyId && isRoleActiveAt(r, meeting.dateTime)),
        }])),
        conventions,
        bodyType: meeting.administrativeBody?.type ?? null,
        cityMayorPersonId: mayor?.id ?? null,
        // Excluded from the rows only where the mayor is not a member of the body (the council); on the committee they vote.
        mayorPersonId: mayor && !mayorIsMemberOf(mayor, meeting.administrativeBody ? { id: meeting.administrativeBodyId!, type: meeting.administrativeBody.type } : null, meeting.dateTime) ? mayor.id : null,
        presidentPersonId: president?.id ?? null,
        secretaryPersonId: conventions?.listOmitsSecretary ? secretary?.id ?? null : null,
    };
}

function entryFacts(d: {
    id: string; subjectId: string; voteResultPhrase: string | null; decisionNumber: string | null; decisionNumberSetByOffice: boolean; entryPicks: unknown;
}, noDecision: boolean): EntryFacts {
    return {
        subjectId: d.subjectId, decisionId: d.id, voteResultPhrase: d.voteResultPhrase,
        decisionNumber: d.decisionNumberSetByOffice ? d.decisionNumber : null, noDecision,
        picks: parseEntryPicks(d.entryPicks),
    };
}

