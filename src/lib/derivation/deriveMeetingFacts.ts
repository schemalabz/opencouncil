import { replayAttendance } from './replayAttendance';
import { outForOwnVote } from './anchors';
import { deriveVotes, phraseOutcome, phrasePermitsInference, statesVote } from './deriveVotes';
import { resolveSession } from './resolveSession';
import { isConfirmedByPerson, type DecisionConventions } from '@/lib/decisionConventions';
import { decisionOrdinal } from './placeEvents';
import { expandPicks } from '@/lib/decisions/entryPicks';
import type { VoteType } from '@prisma/client';
import type {
    DerivedVoteRow, DocumentFacts, DerivationInput, DerivationOutput, EntryFacts, EventRow, Issue, OrderedSubject, PresidingStatement, RollCallRow,
} from './types';

/**
 * Where one document and what we hold about it part company: the layout it
 * printed against the body's recorded one, and the item it says it decided
 * against the subject it is linked to.
 *
 * Neither disagreement changes a derived row — both say the reading may be
 * standing on the wrong ground, which is why they are reported rather than acted
 * on. A body recorded as `mixed` states that its documents vary, so no single
 * layout contradicts it.
 */
function documentDisagreements(
    doc: DocumentFacts, subject: OrderedSubject | undefined, conventions: DecisionConventions | null, cityMayorPersonId: string | null,
    present: ReadonlySet<string> | null,
): Issue[] {
    const issues: Issue[] = [];
    const where = { subjectId: doc.subjectId, decisionId: doc.decisionId, source: 'decision' } as const;
    const expected = conventions?.rollCallLayout;
    if (expected && expected !== 'mixed' && doc.rollCallLayout && doc.rollCallLayout !== expected) {
        issues.push({ code: 'LAYOUT_DISAGREES', ...where, params: { expected, found: doc.rollCallLayout } });
    }
    // Only where both sides name an agenda item. An out-of-agenda subject carries
    // no agendaItemIndex and the number such a document declares counts its
    // position among the out-of-agenda items, so comparing the two numbers there
    // compares different things and every out-of-agenda subject reads as an error.
    if (subject?.agendaItemIndex != null && doc.declaredItemNumber != null
        && doc.declaredOutOfAgenda === false && subject.nonAgendaReason !== 'outOfAgenda'
        && doc.declaredItemNumber !== subject.agendaItemIndex) {
        issues.push({ code: 'ITEM_NUMBER_DISAGREES', ...where, params: { declared: doc.declaredItemNumber, linked: subject.agendaItemIndex } });
    }
    // How the body names its voters, against how this page did. A mismatch is a
    // misread or a wrong convention; the vote rows stay as deriveVotes makes them.
    // The mayor's own FOR is excluded by the city's mayor, not `mayorPersonId`
    // (null wherever the mayor sits as a member): a mayor written apart from the
    // members is not "the page named a member FOR" on any body, committee
    // included — replayAttendance's `mayorWrittenApart` reads the same field.
    const expectedVoters = conventions?.namedVoters;
    const named = doc.namedVotes.filter(v => v.personId !== cityMayorPersonId);
    const namesFor = named.some(v => v.vote === 'FOR');
    // A unanimous page that names every member present on the subject, all with
    // one vote, named every voter, whatever that vote: Athens 4η 9ΖΘΨΩ6Μ-Θ0Ζ names
    // nine members ΚΑΤΑ and then «ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ Δεν εγκρίνει», a unanimous
    // rejection with nobody FOR. A page that names only some of them has lost the
    // FOR names. Where the documents resolve no presence, the page's own list or
    // roll call says who was there, without the members that the same page has
    // absent or out for the vote. With neither, nothing shows which of the two it
    // is, so such a page is not judged.
    const namedIds = new Set(named.map(v => v.personId));
    const out = outForOwnVote(doc, doc.statedDecisionNumber);
    const known = present ?? doc.presentIds?.filter(id => !out.has(id))
        ?? doc.rollCallPresentIds?.filter(id => !out.has(id) && !doc.rollCallAbsentIds?.includes(id)) ?? null;
    const mayNameEveryonePresent = known === null || [...known].every(personId => personId === cityMayorPersonId || namedIds.has(personId));
    const unanimousOneVote = named.length > 0 && mayNameEveryonePresent && phraseOutcome(doc.voteResultPhrase) === 'unanimous'
        && new Set(named.map(v => v.vote)).size === 1;
    const namesNobodyFor = !namesFor && phrasePermitsInference(doc.voteResultPhrase) && !unanimousOneVote;
    // A body that names voters only on a split vote names nobody under «Ομόφωνα»,
    // and everyone under «κατά πλειοψηφία». A phrase that names neither outcome
    // does not say which of the two the page should have done.
    const unlikeBody = expectedVoters === 'dissenters_only' ? namesFor
        : expectedVoters === 'none' ? named.length > 0
        : expectedVoters === 'all' ? namesNobodyFor
        : expectedVoters === 'all_when_split' ? (named.length === 0 ? phraseOutcome(doc.voteResultPhrase) === 'majority' : namesNobodyFor)
        : false;
    if (expectedVoters && unlikeBody) issues.push({ code: 'NAMED_VOTERS_UNEXPECTED', ...where, params: { expected: expectedVoters } });
    return issues;
}

/**
 * One derivation over stored rows: the roll call and the events resolved over
 * every page, attendance replayed (or stated) per subject, vote rows per
 * document, and every gap as an issue. Pure and deterministic.
 */
export function deriveMeetingFacts(input: DerivationInput): DerivationOutput {
    const issues: Issue[] = [];
    if (input.conventions && !isConfirmedByPerson(input.conventions)) {
        issues.push({ code: 'CONVENTIONS_UNCONFIRMED', source: null, params: {} });
    }
    const session = resolveSession(input);
    issues.push(...session.issues);
    // The pages' own roll call and events join what other sources state; the replay
    // ranks the two with SOURCE_PRECEDENCE, so a manual row still wins.
    const entryBySubject = new Map(input.entries.map(e => [e.subjectId, e]));
    const rollCallDifferences = rollCallDisagreements(input, session.rollCall, session.events);
    const replay = replayAttendance({ ...input, rollCall: [...session.rollCall, ...input.rollCall], events: [...session.events, ...input.events],
        absences: session.absences, enteredSubjectIds: new Set(entryBySubject.keys()), rollCallDifferences });
    issues.push(...replay.issues);

    const votes: DerivationOutput['votes'] = [];
    const presiding = new Map<string, PresidingStatement>();
    const subjectById = new Map(input.subjects.map(s => [s.id, s]));
    issues.push(...rollCallDifferences);
    // The office's entry is the record of its subject: its votes are the rows, as a
    // page's are, with FOR inferred for the other present members. Its picks name the
    // members present at the item as replayed now, not at the time of the save.
    for (const entry of input.entries) {
        if (entry.noDecision) continue;
        const present = replay.presentBySubject.get(entry.subjectId) ?? null;
        const absent = replay.absentBySubject.get(entry.subjectId) ?? null;
        const r = deriveVotes(entryAsDocument(entry, expandPicks(entry.picks, present, input.members)), present, input.mayorPersonId, absent);
        votes.push(...r.votes);
        issues.push(...r.issues.map(i => ({ ...i, source: 'manual' as const })));
    }
    for (const doc of input.documents) {
        // Nothing of an unread document is derived: its phrase alone, with no named
        // dissenter to go with it, would make every contested decision unanimous.
        if (!doc.hasExtraction) {
            issues.push({ code: 'UNREAD_DOCUMENT', subjectId: doc.subjectId, decisionId: doc.decisionId, source: 'decision', params: {} });
            continue;
        }
        // A check of a page reads only what the documents state, never the attendance of the office.
        const stated = replay.documentPresenceBySubject.get(doc.subjectId);
        issues.push(...documentDisagreements(doc, subjectById.get(doc.subjectId), input.conventions, input.cityMayorPersonId, stated?.present ?? null));
        const entry = entryBySubject.get(doc.subjectId);
        if (entry) {
            // A page of an entered subject only checks the entry, on the office's presence:
            // its rows and its count describe rows that are not written.
            const page = deriveVotes(doc, replay.presentBySubject.get(doc.subjectId) ?? null, input.mayorPersonId);
            issues.push(...entryDisagreements(entry, doc, page.votes, votes.filter(v => v.subjectId === doc.subjectId)));
        } else {
            votes.push(...deriveVotes(doc, replay.documentVotersBySubject.get(doc.subjectId) ?? null, input.mayorPersonId).votes);
            issues.push(...deriveVotes(doc, stated?.present ?? null, input.mayorPersonId, stated?.absent).issues);
        }
        for (const name of doc.unmatchedNames) issues.push({ code: 'UNMATCHED_NAME', subjectId: doc.subjectId, decisionId: doc.decisionId,
            source: 'decision', rawText: name, params: { name } });
        if (doc.incomplete) issues.push({ code: 'INCOMPLETE_READ', subjectId: doc.subjectId, decisionId: doc.decisionId, source: 'decision',
            params: {} });
        // A read that reached ΑΠΟΦΑΣΙΖΕΙ and lost the vote after it (sparta Ψ2Φ7Ω1Ν-Ι00). A page
        // that does not say ΑΠΟΦΑΣΙΖΕΙ may have no vote at all: a mayor's decision linked to
        // the subject, an announcement. On c1sample the condition finds 3 of 592 pages, all misreads.
        else if (doc.statesBodyDecision && !doc.voteResultPhrase?.trim() && doc.namedVotes.length === 0
            && !Object.values(doc.tally ?? {}).some(n => n != null)) {
            issues.push({ code: 'NO_VOTE_RESULT', subjectId: doc.subjectId, decisionId: doc.decisionId, source: 'decision', params: {} });
        }
        if (doc.closingBlockCut) issues.push({ code: 'CLOSING_BLOCK_CUT', subjectId: doc.subjectId, decisionId: doc.decisionId, source: 'decision', params: {} });
        if (doc.closingReadFailed) issues.push({ code: 'CLOSING_READ_FAILED', subjectId: doc.subjectId, decisionId: doc.decisionId, source: 'decision', params: {} });
        const who = doc.presidedById ?? doc.presidedByName;
        if (who && !presiding.has(who)) presiding.set(who, { personId: doc.presidedById, name: doc.presidedByName });
    }
    if (presiding.size > 1) issues.push({ code: 'PRESIDING_DISAGREES', source: 'decision', params: { presiding: [...presiding.values()] } });

    return { attendance: replay.attendance, votes, issues, rollCall: session.rollCall, events: session.events };
}

/** The entry in the shape `deriveVotes` reads: a page that states its phrase and names its dissenters, and nothing else. */
function entryAsDocument(entry: EntryFacts, votes: ReadonlyMap<string, VoteType>): DocumentFacts {
    return {
        subjectId: entry.subjectId, decisionId: entry.decisionId, voteResultPhrase: entry.voteResultPhrase,
        namedVotes: [...votes].map(([personId, vote]) => ({ personId, vote })), tally: null, presentIds: null, absentIds: null, rollCallPresentIds: null, rollCallAbsentIds: null,
        lists: { rollCallPresent: [], rollCallAbsent: [], decisionPresent: [] }, statedChanges: [], perVoteAbsences: [], nameMatches: null,
        unmatchedNames: [], incomplete: false, rollCallLayout: null, declaredItemNumber: null, declaredOutOfAgenda: null, mayorPresent: null,
        presidedById: null, presidedByName: null, actingSecretaryId: null, hasExtraction: true, statesBodyDecision: true,
        closingBlockCut: false, closingReadFailed: false, statedDecisionNumber: entry.decisionNumber,
    };
}

/**
 * Where a read page of an entered subject states other facts than the entry: the
 * decision number, the outcome its phrase names, and each member's vote. The
 * entry counts; each difference is one issue, so the office can check its Draft
 * Minutes against the published document. Vote rows are compared as
 * derived on both sides, so a page that names only its dissenters agrees with an
 * entry that names the same ones. An entry with no decision states no fact to
 * compare one by one: a page that states a vote is one issue, not one per member.
 */
function entryDisagreements(entry: EntryFacts, doc: DocumentFacts, docVotes: DerivedVoteRow[], entryVotes: DerivedVoteRow[]): Issue[] {
    if (!doc.hasExtraction) return [];
    const issues: Issue[] = [];
    const where = { subjectId: entry.subjectId, decisionId: entry.decisionId, source: 'manual' } as const;
    if (entry.noDecision) return statesVote(doc) ? [{ code: 'ENTRY_DISAGREES', ...where, params: { kind: 'noDecision' } }] : [];
    const pageNumber = doc.statedDecisionNumber?.trim();
    const enteredNumber = entry.decisionNumber?.trim();
    if (pageNumber && enteredNumber && decisionOrdinal(pageNumber) !== decisionOrdinal(enteredNumber)) {
        issues.push({ code: 'ENTRY_DISAGREES', ...where, params: { kind: 'decisionNumber', entered: enteredNumber, document: pageNumber } });
    }
    const enteredOutcome = phraseOutcome(entry.voteResultPhrase) ?? 'none';
    const pageOutcome = phraseOutcome(doc.voteResultPhrase) ?? 'none';
    if (pageOutcome !== 'none' && enteredOutcome !== pageOutcome) {
        issues.push({ code: 'ENTRY_DISAGREES', ...where, params: { kind: 'result', entered: enteredOutcome, document: pageOutcome } });
    }
    // A page with no vote rows at all (no phrase to infer from, nobody named) says nothing to compare.
    if (docVotes.length === 0) return issues;
    const byPerson = (rows: DerivedVoteRow[]) => new Map(rows.map(v => [v.personId, v.voteType]));
    const entered = byPerson(entryVotes), page = byPerson(docVotes);
    for (const personId of [...new Set([...entered.keys(), ...page.keys()])].sort()) {
        const e: VoteType | 'none' = entered.get(personId) ?? 'none';
        const d: VoteType | 'none' = page.get(personId) ?? 'none';
        if (e !== d) issues.push({ code: 'ENTRY_DISAGREES', ...where, personId, params: { kind: 'vote', entered: e, document: d } });
    }
    return issues;
}

/**
 * Where the office's roll call and the one the pages resolve state another status
 * for one person. The office's row counts (SOURCE_PRECEDENCE, `rankRollCall`).
 *
 * Where each page prints the state at its own decision, the pages' roll call is
 * the first page's list, and the replay compares that list at its item. Here it
 * would be the same difference twice, or a departure before that item read as
 * another attendance at the start. The mayor outside the body has no row at an
 * item, so the comparison here is the only one.
 *
 * A cumulative list names the late arrivals as well, so it agrees with a member
 * whom the office has absent at the start and either side has arriving later.
 */
function rollCallDisagreements(input: DerivationInput, pages: RollCallRow[], pageEvents: EventRow[]): Issue[] {
    const fromPages = new Map(pages.map(r => [r.personId, r.status]));
    const comparedAtItem = new Set(input.conventions?.presentListMeaning === 'per_decision'
        ? input.documents.flatMap(d => [...d.rollCallPresentIds ?? [], ...d.rollCallAbsentIds ?? []]).filter(id => id !== input.mayorPersonId) : []);
    const arrivals = input.conventions?.presentListMeaning === 'cumulative' ? [...input.events, ...pageEvents].filter(e => e.kind === 'ARRIVAL') : [];
    const arrivesLater = new Set(arrivals.map(e => e.personId));
    return input.rollCall.filter(r => r.source === 'manual' && !comparedAtItem.has(r.personId)).flatMap((r): Issue[] => {
        const page = fromPages.get(r.personId);
        if (r.status === 'ABSENT' && arrivesLater.has(r.personId)) return [];
        return page && page !== r.status
            ? [{ code: 'ENTRY_DISAGREES', personId: r.personId, source: 'manual', params: { kind: 'rollCall', entered: r.status, document: page } }]
            : [];
    });
}
