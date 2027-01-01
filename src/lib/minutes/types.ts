import type { AuthorityType, NonAgendaReason, Realm } from '@prisma/client';
import type { PhraseOutcome } from '@/lib/derivation/deriveVotes';
export interface MinutesMember {
    personId: string;
    name: string;
    /** The party's short name; the lists group substitutes by it. */
    party: string | null;
    /** What the minutes print for the party: «ΝΔ, Επικεφαλής» for its head, and «ΝΔ» alone in the minutes of a committee (getSpeakerLabels). */
    partyLabel: string | null;
}

export interface MinutesAttendance {
    present: MinutesMember[];
    absent: MinutesMember[];
}

export interface MinutesCouncilComposition {
    /**
     * `note` is the parenthesis printed after the name on the ΔΗΜΑΡΧΟΣ line, or on
     * the ΠΡΟΕΔΡΟΣ line of a committee the mayor presides: absence at the roll call, and the mayor's own arrivals and departures.
     * Who presided in an absent president's place is `presidedBy`. Null when there is nothing to say — the
     * renderers then fall back to the ΑΠΩΝ/ΑΠΟΥΣΑ label they derive themselves.
     */
    mayor: { name: string; personId: string; note: string | null } | null;
    president: { name: string; personId: string } | null;
    /**
     * Who presided, as the documents state it: the first document that names
     * one (its `presidedBy`). The name is the roster name when the document's
     * name resolved to a person, else the name as the document printed it.
     * `buildRollCall` names this person on the ΠΡΟΕΔΡΟΣ line when the president
     * was absent and this is someone else. Absent or null when no document names one.
     */
    presidedBy?: { name: string; personId: string | null } | null;
    members: MinutesMember[];
    /** Substitute members (αναπληρωματικά μέλη) — only for committees */
    substituteMembers: MinutesMember[];
}

/** A person on a line of the committee composition. The name has the surname first. */
export interface MinutesCommitteeSeat {
    personId: string;
    name: string;
}

/**
 * The full composition of a committee on the date of the meeting (#1152). It
 * comes from the roles and not from the attendance: a member who did not
 * attend is in it, and so is a substitute whom no document names.
 */
export interface MinutesCommitteeComposition {
    /**
     * `office` is the full title of the office that the president holds in the
     * city («Αντιδήμαρχος Τεχνικών Υπηρεσιών»). Null when they hold none.
     */
    president: (MinutesCommitteeSeat & { office: string | null }) | null;
    /** The regular members in elected order. The president is not in this list. */
    regularMembers: MinutesCommitteeSeat[];
    /** The substitute members in elected order. */
    substituteMembers: MinutesCommitteeSeat[];
}

/** The office a roll-call list prints after an absent president's name: «ΠΡΟΕΔΡΟΣ», with «ΔΗΜΑΡΧΟΣ» when the president is the mayor. */
export interface MinutesRollCallOffice {
    isMayor: boolean;
    /** For the languages whose word for the office has a feminine form. */
    feminine: boolean;
}

/** A member on a roll-call list, and whether they sit as a substitute (αναπληρωματικό μέλος). */
export interface MinutesRollCallMember {
    member: MinutesMember;
    isSubstitute: boolean;
    /** Set on the absent president's entry of the absent list, null on every other entry. */
    office: MinutesRollCallOffice | null;
}

/**
 * The roll call as the minutes print it, before a renderer draws it: the DOCX
 * and the decisions page both read these lines from `buildRollCall`.
 *
 * `note` is the parenthesis the documents give (the mayor's note); `printedNote`
 * is what the minutes print in its place, which falls back to ΑΠΩΝ/ΑΠΟΥΣΑ.
 * A renderer in another language prints `note` and its own word for absent.
 */
export interface MinutesRollCall {
    isCommittee: boolean;
    /**
     * The heading over the flat member list (`compositionHeading`): the
     * council's by name, «ΜΕΛΗ» for a youth council. Null for a committee, which prints its present and absent lists
     * instead of a composition.
     */
    compositionHeading: string | null;
    /**
     * The ΔΗΜΑΡΧΟΣ line. Councils only: a committee counts a member mayor in its
     * lists and names the mayor on the president's line, when the mayor presides.
     * A youth council (#829) has no line either: the mayor is not
     * part of it, and attends as a guest. `feminine` picks the gendered word
     * for absent.
     */
    mayor: { name: string; personId: string; absent: boolean; feminine: boolean; note: string | null; printedNote: string | null } | null;
    /**
     * The ΠΡΟΕΔΡΟΣ line. `name` and `personId` are the president's. `isMayor`: a
     * committee's president is the mayor, and the line prints «(ΔΗΜΑΡΧΟΣ)» after
     * the name, then the mayor's note, as the minutes print it. The note holds the
     * mayor's arrivals and departures, and the changes list then leaves them out.
     *
     * `presidedBy`: the president was absent and a document names another person
     * who presided. The line then names that person first, and the parenthesis
     * says that the president (the mayor, when `isMayor`) was absent:
     * «ΠΡΟΕΔΡΟΣ: Μετικαρίδης Θεόδωρος (λόγω απουσίας της ΠΡΟΕΔΡΟΥ, ΔΗΜΑΡΧΟΥ Καφατσάκη Τίνα)».
     * The president is then in the absent list, and the line carries no mayor's note.
     * `feminine` picks the gendered words.
     *
     * `printedName` and `printedNote` are the line as the minutes print it.
     */
    president: {
        name: string;
        personId: string;
        absent: boolean;
        isMayor: boolean;
        feminine: boolean;
        presidedBy: { name: string; personId: string | null } | null;
        note: string | null;
        printedName: string;
        printedNote: string | null;
    } | null;
    /**
     * Committee: the «Παρόντες» column, substitutes after their party. Council:
     * the members of the ΣΥΝΘΕΣΗ who are not absent.
     */
    present: MinutesRollCallMember[];
    /**
     * Committee: the «Απόντες» column. Council: the «απουσίαζαν οι» sentence,
     * which leaves out an absent president whose own line says they were absent.
     * An absent president whose line names who presided is in the list, with
     * `office` set.
     */
    absent: MinutesRollCallMember[];
}

/** The lists a vote result prints, one per vote value. All empty when the document named no voter. */
export interface MinutesVoteMembers {
    forMembers: MinutesMember[];
    againstMembers: MinutesMember[];
    abstainMembers: MinutesMember[];
    /** Members who declared physical presence but did not participate in the vote (ΠΑΡΩΝ) */
    presentMembers: MinutesMember[];
    /** Members who declined to participate (ΑΠΟΧΗ) */
    didNotVoteMembers: MinutesMember[];
    absentMembers: MinutesMember[];
}

/**
 * A counted result, or — when the document named no voter in favour — what its
 * own phrase says. The two carry different outcome fields, because a phrase-only
 * result has no counts to read `passed` or a unanimity off: «Κατά πλειοψηφία
 * απορρίπτει» did not pass, and a phrase that counts votes without naming an
 * outcome is neither unanimous nor a majority. Its FOR list is empty because
 * nobody was named in favour, not because nobody voted in favour. The other
 * lists hold the voters the page named (ΚΑΤΑ, ΛΕΥΚΟ, ΠΑΡΩΝ) and the absent
 * members, and the minutes print them under the phrase.
 */
export type MinutesVoteResult = MinutesVoteMembers & (
    | { fromPhraseOnly: false; passed: boolean; isUnanimous: boolean }
    | {
        fromPhraseOnly: true;
        /** The outcome the phrase names, null when it names none. */
        outcome: PhraseOutcome | null;
        /** The phrase as the document wrote it, printed whole when it names no outcome. */
        phrase: string;
    }
);

/**
 * What the transcript holds for a subject, in the terms of DiscussionStatus.
 * `start` is where the subject sits in the meeting: the first utterance that
 * is not a procedural vote, or the first procedural vote when that is all
 * there is — the same time `discussionOrderKeys` sorts the subject at.
 */
export interface MinutesDiscussionSummary {
    /**
     * 'discussed' = SUBJECT_DISCUSSION present; 'voteOnly' = only VOTE; 'other'
     * = linked utterances exist but none is SUBJECT_DISCUSSION or VOTE
     * (ATTENDANCE, OTHER, null status, or only PROCEDURAL_VOTE); 'none' = no
     * linked utterance at all.
     */
    kind: 'discussed' | 'voteOnly' | 'other' | 'none';
    /** Seconds of SUBJECT_DISCUSSION utterances. 0 unless kind is 'discussed'. */
    seconds: number;
    /** Timestamp in seconds, null when the subject has no linked utterance. */
    start: number | null;
}

export interface MinutesSpeakerEntry {
    type: 'speaker';
    speakerName: string;
    party: string | null;
    /** What the minutes print for the party: «ΝΔ, Επικεφαλής» for its head, and «ΝΔ» alone in the minutes of a committee (getSpeakerLabels). */
    partyLabel: string | null;
    role: string | null;
    text: string;
    timestamp: number;
    /** Debug: DiscussionStatus of the first utterance in this block */
    debugStatus?: string | null;
    /** Debug: discussionSubjectId of the first utterance in this block */
    debugSubjectId?: string | null;
    /** The name of a bookmark at the start of the speech. Only `markClassification` sets one. */
    bookmark?: string;
}

export interface MinutesCrossSubjectEntry {
    type: 'cross-subject';
    /** 'start' = beginning of cross-subject block, 'end' = return to original subject */
    direction: 'start' | 'end';
    subject: { id: string; name: string };
}

export type MinutesTranscriptEntry = MinutesSpeakerEntry | MinutesCrossSubjectEntry;

/**
 * Every subject name inside `MinutesData` is the item as written on the official
 * agenda, when the subject has one. Otherwise it is the summary name. This
 * includes the cross-reference names: `MinutesCrossSubjectEntry.subject.name`
 * and `MinutesAttendanceChange.atSubject.name`. `getMinutesData` resolves the
 * name once, through `agendaItemTitleOrName`.
 */
export interface MinutesSubject {
    subjectId: string;
    agendaItemIndex: number | null;
    agendaSectionIndex: number | null;
    nonAgendaReason: NonAgendaReason | null;
    withdrawn: boolean;
    name: string;

    discussedWith: {
        id: string;
        name: string;
        agendaItemIndex: number | null;
        nonAgendaReason: NonAgendaReason | null;
    } | null;

    /** Subjects whose discussion partially occurred within another subject's section */
    discussedElsewhere: Array<{
        subjectId: string;
        name: string;
        agendaItemIndex: number | null;
    }> | null;

    decision: {
        /** The number the decision carries. Rendered as Αρ. Απόφασης. */
        decisionNumber: string | null;
        /** Diavgeia's protocol number. Municipality-defined; not necessarily the decision number. */
        protocolNumber: string | null;
        excerpt: string | null;
        references: string | null;
        /** What the document itself says about the vote («Ομόφωνα»), verbatim. */
        voteResultPhrase: string | null;
        /** Nobody read the document (`isUnreadDecision`): the minutes lack its text and its votes. */
        unread: boolean;
    } | null;

    /**
     * Who presided at this subject: the `presidedBy` of this subject's own
     * document, else the meeting's (`MinutesCouncilComposition.presidedBy`).
     * The subject's roll call (`buildRollCall`) names this person on the
     * ΠΡΟΕΔΡΟΣ line when the president was absent. The meeting's own roll call
     * keeps the meeting's value.
     */
    presidedBy: { name: string; personId: string | null } | null;

    attendance: MinutesAttendance | null;
    voteResult: MinutesVoteResult | null;
    discussion: MinutesDiscussionSummary;
    /** Orphaned utterances that fall between the previous subject and this one */
    preDiscussionEntries: MinutesTranscriptEntry[];
    transcriptEntries: MinutesTranscriptEntry[];
}

export interface MinutesAttendanceChange {
    personId: string;
    name: string;
    type: 'arrival' | 'departure';
    /**
     * What the document pinned the change to when it is not an agenda item
     * («στην απόφαση 286», «στις 19:45»); printed instead of the subject label.
     * Null when the change is reconstructed from attendance diffs.
     */
    anchorLabel?: string | null;
    /** The sentence the document states the change in. Absent for changes reconstructed from attendance diffs. */
    rawText?: string;
    /** The agenda item where this change is first observed (subject immediately after the change) */
    atSubject: {
        id: string;
        name: string;
        agendaItemIndex: number | null;
        nonAgendaReason: NonAgendaReason | null;
        /** Sequential number among out-of-agenda subjects (1-based), null for regular items */
        outOfAgendaIndex: number | null;
    };
}

/**
 * When a subject's procedural vote happened: the vote to admit an out-of-agenda
 * item, or to withdraw or postpone one. One per subject, at its first
 * PROCEDURAL_VOTE utterance. These votes never place a subject in the discussion
 * order — the decisions page reads the timestamp to date a withdrawal.
 *
 * Carries the id and the time only. Everything else about the subject is on the
 * `MinutesSubject` the id names, and this payload ships whole to the browser.
 */
export interface MinutesProceduralVote {
    subjectId: string;
    timestamp: number;
}

/**
 * A value that a fixed sentence or the signature block of the minutes names,
 * and that the app does not hold for a meeting, or holds in a form that the
 * document cannot print. `buildFixedSentences` and `buildSigners` say when each
 * one is missing.
 */
export type MissingValue =
    | 'invitationProtocol'
    | 'presidentName'
    | 'presidingPerson'
    | 'secretary'
    | 'bodyName'
    | 'municipalityName'
    | 'meetingKind'
    | 'sessionNumber'
    | 'meetingFormat'
    | 'place';

/**
 * A fixed sentence as the minutes print it: `text` is the sentence without the
 * phrase of each missing value, and `missing` names those values.
 */
export interface FixedSentence {
    text: string;
    missing: MissingValue[];
}

/** The fixed sentences of the minutes (#1036). No person types them: the values of the meeting give the words. */
export interface MinutesFixedSentences {
    /** The invitation paragraph: «Κατόπιν της … πρόσκλησης … συνήλθε …». */
    invitation: FixedSentence;
    /** The quorum and start sentence: «Αφού διαπιστώθηκε η απαρτία, … κήρυξε την έναρξη …». */
    quorumStart: FixedSentence;
}

/** One person who signs the minutes: the title as the block prints it («Ο Πρόεδρος», «Γραμματέας»), and the name. */
export interface MinutesSigner {
    title: string;
    name: string;
}

/**
 * Who signs the minutes (#1050): the secretary and the person who presided.
 * A signer that the app cannot name is null, and `missing` names the value.
 */
export interface MinutesSigners {
    secretary: MinutesSigner | null;
    /** The person who presided: the president, or the stand-in that the documents name. */
    presiding: MinutesSigner | null;
    missing: MissingValue[];
}

/**
 * The JSON of the minutes route. The minutes hold no template, so the route
 * adds the values that the template of the body prints without.
 */
export type MinutesJson = MinutesData & { missingFixedValues: MissingValue[] };

export interface MinutesData {
    city: {
        name: string;
        name_municipality: string;
        timezone: string;
        logoImage: string | null;
        /** Owns the domain the printed link points at. */
        realm: Realm;
        /** A region gets the tables of the decisions page and no document (authorityHasDocument). */
        authorityType: AuthorityType;
    };
    meeting: {
        id: string;
        cityId: string;
        name: string;
        dateTime: string; // ISO string for JSON serialization
    };
    administrativeBody: { name: string; type: string } | null;
    councilComposition: MinutesCouncilComposition | null;
    /**
     * `getMinutesData` sets it for a body of type committee, and null for any
     * other body. It is optional for the data that a caller builds by hand: the
     * block that prints it then prints nothing.
     */
    committeeComposition?: MinutesCommitteeComposition | null;
    /** Members absent at the start of the meeting (initial roll call) */
    absentMembers: MinutesMember[] | null;
    /** Orphaned utterances before the first subject (opening remarks, procedural content) */
    preambleEntries: MinutesTranscriptEntry[];
    /** Mid-meeting arrivals and departures */
    attendanceChanges: MinutesAttendanceChange[];
    /** Discussion order summary, only set when subjects were discussed out of natural order */
    discussionOrderLabel: string | null;
    /** Procedural votes in time order. Empty when the transcript has none. */
    proceduralVotes: MinutesProceduralVote[];
    subjects: MinutesSubject[];
    /** Orphaned utterances after the last subject (closing remarks) */
    epilogueEntries: MinutesTranscriptEntry[];
    /**
     * `getMinutesData` always sets it. It is optional for the data that a caller
     * builds by hand: such data has no fixed sentence, and a block that prints
     * one prints nothing.
     */
    fixedSentences?: MinutesFixedSentences;
    /**
     * `getMinutesData` always sets it. Optional as `fixedSentences` is: the
     * signature block prints nothing for data with no signers.
     */
    signers?: MinutesSigners;
}
