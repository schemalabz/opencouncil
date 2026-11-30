import type { NonAgendaReason, VoteType } from '@prisma/client';
import { compareAgendaPosition } from '@/lib/utils';
import { agendaItemTitleOrName, isRecordSubject, recordSection, type RecordSection } from '@/lib/utils/subjects';
import { hasRecordedVote, resultKey, type ResultKey } from '@/lib/utils/decisionResult';
import { calculateVoteResult, type VoteCounts } from '@/lib/utils/votes';
import { phraseOutcome } from '@/lib/derivation/deriveVotes';
import { namedVoteGroups, type NamedVoteGroup, type TableVoter } from './namedVotes';

/**
 * A subject as the Πίνακας αποφάσεων reads it. The meeting page's subjects
 * carry this shape as they are; the admin decisions page maps its own
 * decisions and votes onto it, because it refreshes both after every write
 * while the page's subjects stay as the server rendered them.
 */
export interface DecisionTableSubject {
    id: string;
    name: string;
    agendaItemTitle: string | null;
    agendaItemIndex: number | null;
    agendaSectionIndex: number | null;
    nonAgendaReason: NonAgendaReason | null;
    withdrawn: boolean;
    noDecision: boolean;
    /** What the transcript says the body decided (`Subject.outcome`). */
    outcome: string | null;
    decision: {
        decisionNumber: string | null;
        protocolNumber: string | null;
        /** Null on a decision the office entered whose document is not published yet. */
        pdfUrl: string | null;
        ada: string | null;
        /** What the document decides, in a sentence or two (`Decision.summary`). */
        summary: string | null;
        /** The office entered this decision from its Draft Minutes (`Decision.enteredById`). Absent reads as false. */
        entered?: boolean;
        /** The result phrase on the row: the office's choice on an entered decision. */
        voteResultPhrase?: string | null;
    } | null;
    /** A vote names its member where the reader needs the names (the DOCX); the on-screen tables count the types only. */
    votes: ReadonlyArray<{ voteType: VoteType; personId?: string }>;
    /** Who was present at the item; the DOCX reads it to name a whole party. Absent where nothing names voters. */
    presence?: ReadonlyArray<{ personId: string; status: 'PRESENT' | 'ABSENT' }>;
}

/** What naming the voters needs: who each member is, and whether the body's table names parties (a council) or members (a committee). */
export interface VoterContext {
    voters: ReadonlyMap<string, TableVoter>;
    groupByParty: boolean;
}

/** Where a row's summary comes from. The document is the official record and wins. */
export type SummarySource = 'document' | 'discussion';

export interface DecisionTableRow {
    subject: {
        id: string;
        /** The item as written on the official agenda, else the summary name. */
        name: string;
        agendaItemIndex: number | null;
        nonAgendaReason: NonAgendaReason | null;
        withdrawn: boolean;
        noDecision: boolean;
    };
    section: RecordSection;
    /** Null while no decision is linked: the row is pending. */
    decision: {
        /** The decision's own number, else Diavgeia's protocol number, else null when the document carries neither. */
        number: string | null;
        /** Null while the decision is the office's entry only. */
        pdfUrl: string | null;
        ada: string | null;
    } | null;
    result: ResultKey;
    /** The counts behind the result word. Null unless a vote stands behind the word. */
    voteCounts: VoteCounts | null;
    /** The members who did not vote FOR, by vote; empty unless the builder was given a {@link VoterContext}. */
    named: NamedVoteGroup[];
    summary: { text: string; source: SummarySource } | null;
}

/**
 * The message key of each result word, in the `decisionsTable` namespace. A
 * withdrawn row has no key: it prints the withdrawal label, which depends on
 * the register. The `Record` over the union is what keeps the map complete
 * when `ResultKey` gains a member.
 */
export const RESULT_MESSAGE_KEY: Record<Exclude<ResultKey, 'withdrawn'>, string> = {
    unanimous: 'result.unanimous',
    majority: 'result.majority',
    rejected: 'result.rejected',
    none: 'result.none',
    noVote: 'result.noVote',
    noDecision: 'result.noDecision',
};

export interface DecisionTable {
    /** Agenda order: the items taken up out of the agenda first, then the agenda by section and number. */
    rows: DecisionTableRow[];
    /** The subjects before the agenda. They never take a decision, so the table folds them into one line. */
    beforeAgenda: { id: string; name: string }[];
}

/**
 * The rows of the Πίνακας αποφάσεων, built once for the three surfaces that
 * print it: the admin decisions page, the public panel and the DOCX. One
 * builder, so the three cannot disagree on which subjects are rows, in what
 * order, or on the result word beside each one.
 */
export function buildDecisionTable(subjects: ReadonlyArray<DecisionTableSubject>, voters?: VoterContext): DecisionTable {
    return {
        rows: orderRecordSubjects(subjects).map(subject => buildRow(subject, voters)),
        beforeAgenda: subjects
            .filter(s => !isRecordSubject(s))
            .map(s => ({ id: s.id, name: agendaItemTitleOrName(s) })),
    };
}

/**
 * The record subjects in the order a posted Πίνακας is written in: the items
 * taken up out of the agenda first, then the agenda by section and number —
 * the same order the minutes print (issue 366).
 */
export function orderRecordSubjects<T extends {
    agendaItemIndex: number | null;
    agendaSectionIndex: number | null;
    nonAgendaReason: string | null;
}>(subjects: ReadonlyArray<T>): T[] {
    const record = subjects.filter(isRecordSubject);
    return [
        ...record.filter(s => recordSection(s) === 'outOfAgenda'),
        ...record.filter(s => recordSection(s) === 'agenda').sort(compareAgendaPosition),
    ];
}

function buildRow(subject: DecisionTableSubject, voters: VoterContext | undefined): DecisionTableRow {
    const result = entryResult(subject) ?? resultKey({ withdrawn: subject.withdrawn, noDecision: subject.noDecision, hasDecision: subject.decision !== null, votes: subject.votes });
    const present = subject.presence ? new Set(subject.presence.filter(a => a.status === 'PRESENT').map(a => a.personId)) : null;
    return {
        subject: {
            id: subject.id,
            name: agendaItemTitleOrName(subject),
            agendaItemIndex: subject.agendaItemIndex,
            nonAgendaReason: subject.nonAgendaReason,
            withdrawn: subject.withdrawn,
            noDecision: subject.noDecision,
        },
        section: recordSection(subject),
        decision: subject.decision
            ? {
                number: subject.decision.decisionNumber || subject.decision.protocolNumber || null,
                pdfUrl: subject.decision.pdfUrl,
                ada: subject.decision.ada,
            }
            : null,
        result,
        voteCounts: hasRecordedVote(result) ? calculateVoteResult([...subject.votes]) : null,
        named: voters && hasRecordedVote(result) ? namedVoteGroups(subject.votes, present?.size ? present : null, voters.voters, voters.groupByParty) : [],
        summary: summaryOf(subject),
    };
}

/**
 * The result the office chose, for an entered item that has no FOR row yet: the
 * derivation infers FOR only from a roll call, so before one exists the counted
 * rows would read «rejected» or say nothing. Once FOR rows exist they decide.
 */
function entryResult(subject: DecisionTableSubject): ResultKey | null {
    if (subject.withdrawn || subject.noDecision || !subject.decision?.entered || subject.votes.some(v => v.voteType === 'FOR')) return null;
    return phraseOutcome(subject.decision.voteResultPhrase);
}

/**
 * The document's summary when the document has one, else what the transcript
 * says. A withdrawn subject decided nothing. The «Περίληψη» the office entered is
 * the whole of it: the office writes one only where the title does not show the
 * decision, so an empty one means the title says it all (G7).
 */
function summaryOf(subject: DecisionTableSubject): DecisionTableRow['summary'] {
    if (subject.withdrawn) return null;
    const document = subject.decision?.summary?.trim();
    if (document) return { text: document, source: 'document' };
    if (subject.decision?.entered) return null;
    const discussion = subject.outcome?.trim();
    if (discussion) return { text: discussion, source: 'discussion' };
    return null;
}
