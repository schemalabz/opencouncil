// The two fixed sentences of the minutes (#1036), from the values of a meeting.
// The words are the same for each body. A value fills one phrase, and a
// missing value removes that phrase. This module reads no database.
import type { MeetingFormat, MeetingKind } from '@prisma/client';
import { meetingKindTitle } from '@opencouncil/ui/lib/meeting-title';
import { extractFirstName, isFemaleName } from '@/lib/formatters/name';
import { formatClockTime, formatDate, formatWeekday } from '@/lib/formatters/time';
import { MEETING_FORMATS, UNSTATED_FORMAT } from '@/lib/meetingLifecycleRules';
import { nameGenitive } from '@/lib/utils/geniki';
import type { FixedSentence, MinutesFixedSentences, MissingValue } from './types';

/** The values of a meeting that the fixed sentences name, as the app holds them. */
export interface FixedSentenceValues {
    /**
     * The protocol number and the date of the invitation, as the invitation
     * prints them: «12345/05-03-2026». The app does not hold them yet
     * (opencouncil-tasks#131), so each caller passes null.
     */
    invitationProtocol: string | null;
    /** The president of the body, first name first, as the roster holds the name. */
    presidentName: string | null;
    /**
     * Who presided in the place of the president, null when the president
     * presided. `name` is the roster name, first name first. It is null when
     * the president was absent and no document names a person of the roster:
     * the sentence then cannot tell the gender of the title.
     */
    standIn: { name: string | null } | null;
    /** `AdministrativeBody.name`. */
    bodyName: string | null;
    /** `City.name_municipality`: «Δήμος Χανίων». */
    municipalityName: string;
    kind: MeetingKind | null;
    urgent: boolean;
    sessionNumber: number | null;
    dateTime: Date;
    timezone: string;
    format: MeetingFormat | null;
    /** The place of the meeting, or else the hall of its body. */
    place: string | null;
}

/**
 * The bodies that the sentences can name, by the name of the body. A sentence
 * needs the name with its article, and one time in the genitive. No rule gives
 * these forms for a free name, so a body with another name is a missing value.
 */
const BODY_FORMS: Record<string, { nominative: string; genitive: string }> = {
    'Δημοτικό Συμβούλιο': { nominative: 'το Δημοτικό Συμβούλιο', genitive: 'του Δημοτικού Συμβουλίου' },
    'Δημοτική Επιτροπή': { nominative: 'η Δημοτική Επιτροπή', genitive: 'της Δημοτικής Επιτροπής' },
    'Οικονομική Επιτροπή': { nominative: 'η Οικονομική Επιτροπή', genitive: 'της Οικονομικής Επιτροπής' },
    'Επιτροπή Ποιότητας Ζωής': { nominative: 'η Επιτροπή Ποιότητας Ζωής', genitive: 'της Επιτροπής Ποιότητας Ζωής' },
    'Δημοτικό Συμβούλιο Νέων': { nominative: 'το Δημοτικό Συμβούλιο Νέων', genitive: 'του Δημοτικού Συμβουλίου Νέων' },
};

function bodyForms(bodyName: string | null) {
    return bodyName ? BODY_FORMS[bodyName.trim().replace(/\s+/g, ' ')] ?? null : null;
}

/** «Δήμος Χανίων» gives «του Δήμου Χανίων»: the place is in the genitive already. Null for a name of another shape. */
function municipalityGenitive(municipalityName: string): string | null {
    const place = /^Δήμος\s+(.+)$/.exec(municipalityName.trim())?.[1];
    return place ? `του Δήμου ${place}` : null;
}

const FORMAT_WORDS = {
    inPerson: 'δια ζώσης',
    remote: 'με τηλεδιάσκεψη',
    hybrid: 'δια ζώσης και με τηλεδιάσκεψη',
    byCirculation: 'δια περιφοράς',
} as const satisfies Record<MeetingFormat, string>;

/**
 * «τακτική συνεδρίαση», «έκτακτη συνεδρίαση», «ειδική συνεδρίαση
 * λογοδοσίας», «έκτακτη ειδική συνεδρίαση προϋπολογισμού»: the words of the
 * title of a meeting (`meetingKindTitle`), in the middle of a sentence.
 */
function kindPhrase(kind: MeetingKind | null, urgent: boolean): string | null {
    const ordinaryUrgent = urgent && kind === 'ordinary';
    const title = meetingKindTitle(kind, null, 'el', ordinaryUrgent);
    if (!title) return null;
    return `${urgent && !ordinaryUrgent ? 'έκτακτη ' : ''}${title.toLocaleLowerCase('el')}`;
}

/** A person by name, with the gender that the first name gives (`isFemaleName`, as the roll call reads it). */
function person(name: string | null) {
    return name ? { name, feminine: isFemaleName(extractFirstName(name)) } : null;
}

/** The person who presided, with the title in the nominative and no article, or the value that is missing. */
export type Presider =
    | { title: 'Πρόεδρος' | 'Προεδρεύων' | 'Προεδρεύουσα'; name: string; feminine: boolean; standIn: boolean }
    | { missing: MissingValue };

/**
 * Who presided: the stand-in when another person presided, with the title
 * «Προεδρεύων» or «Προεδρεύουσα», else the president. The start sentence and
 * the signature block both read this rule.
 */
export function presiderOf(values: Pick<FixedSentenceValues, 'presidentName' | 'standIn'>): Presider {
    if (values.standIn) {
        const standIn = person(values.standIn.name);
        return standIn
            ? { ...standIn, title: standIn.feminine ? 'Προεδρεύουσα' : 'Προεδρεύων', standIn: true }
            : { missing: 'presidingPerson' };
    }
    const president = person(values.presidentName);
    return president ? { ...president, title: 'Πρόεδρος', standIn: false } : { missing: 'presidentName' };
}

/**
 * «Κατόπιν της με αρ. πρωτ. [αριθμός/ημερομηνία] πρόσκλησης [του/της]
 * Προέδρου [του οργάνου] κ. [όνομα], συνήλθε, σε [είδος] συνεδρίαση, [το
 * όργανο] του [Δήμου], την [ημερομηνία], ημέρα [ημέρα] και ώρα [ώρα],
 * [τρόπος], [τόπος].»
 *
 * The president of the body calls the meeting, so this sentence names the
 * president also when another person presided.
 */
export function invitationSentence(values: FixedSentenceValues): FixedSentence {
    const missing: MissingValue[] = [];
    const body = bodyForms(values.bodyName);
    if (!body) missing.push('bodyName');

    let text = 'Κατόπιν της';
    if (values.invitationProtocol) text += ` με αρ. πρωτ. ${values.invitationProtocol}`;
    else missing.push('invitationProtocol');
    text += ' πρόσκλησης';

    const president = person(values.presidentName);
    if (president) {
        // The title is in the genitive, so the name is in the genitive also.
        text += ` ${president.feminine ? 'της' : 'του'} Προέδρου${body ? ` ${body.genitive}` : ''} κ. ${nameGenitive(president.name, president.feminine)}`;
    } else {
        missing.push('presidentName');
    }

    text += ', συνήλθε';
    const kind = kindPhrase(values.kind, values.urgent);
    if (kind) text += `, σε ${kind},`;
    else missing.push('meetingKind');

    if (body) {
        const municipality = municipalityGenitive(values.municipalityName);
        if (!municipality) missing.push('municipalityName');
        text += ` ${body.nominative}${municipality ? ` ${municipality}` : ''},`;
    }

    // «10 Δεκεμβρίου 2026» with the ordinal of the day: «την 10η Δεκεμβρίου 2026».
    const date = formatDate(values.dateTime, values.timezone, 'el').replace(/^\d+/, day => `${day}η`);
    text += ` την ${date}, ημέρα ${formatWeekday(values.dateTime, values.timezone, 'el')} και ώρα ${formatClockTime(values.dateTime, values.timezone, 'el')}`;

    const format = values.format
        ? { words: FORMAT_WORDS[values.format], showsPlace: MEETING_FORMATS[values.format].showsPlace }
        : { words: null, showsPlace: UNSTATED_FORMAT.showsPlace };
    if (format.words) text += `, ${format.words}`;
    else missing.push('meetingFormat');

    // A remote meeting and a meeting by circulation have no place: nothing is missing there.
    if (format.showsPlace) {
        // The app holds the place as a label («Αίθουσα Δημοτικού Συμβουλίου,
        // Δημαρχείο»). «στο …» needs the accusative, so the label prints as a name.
        if (values.place) text += `, στον χώρο «${values.place}»`;
        else missing.push('place');
    }

    return { text: `${text}.`, missing };
}

/**
 * «Αφού διαπιστώθηκε η απαρτία, [ο/η] Πρόεδρος [του οργάνου] κ. [όνομα]
 * κήρυξε την έναρξη της [αριθμός]ης συνεδρίασης.»
 *
 * When another person presided, the sentence names that person with the title
 * «ο Προεδρεύων» or «η Προεδρεύουσα», and does not name the body. With no
 * person to name, the sentence is in the passive: «… κηρύχθηκε η έναρξη …».
 */
export function quorumStartSentence(values: FixedSentenceValues): FixedSentence {
    const missing: MissingValue[] = [];
    let subject: string | null = null;

    const presider = presiderOf(values);
    if ('missing' in presider) {
        missing.push(presider.missing);
    } else {
        // The title of a stand-in does not name the body.
        const body = presider.standIn ? null : bodyForms(values.bodyName);
        if (!presider.standIn && !body) missing.push('bodyName');
        subject = `${presider.feminine ? 'η' : 'ο'} ${presider.title}${body ? ` ${body.genitive}` : ''} κ. ${presider.name}`;
    }

    const session = values.sessionNumber ? `της ${values.sessionNumber}ης συνεδρίασης` : 'της συνεδρίασης';
    if (!values.sessionNumber) missing.push('sessionNumber');

    const start = subject ? `${subject} κήρυξε την έναρξη` : 'κηρύχθηκε η έναρξη';
    return { text: `Αφού διαπιστώθηκε η απαρτία, ${start} ${session}.`, missing };
}

export function buildFixedSentences(values: FixedSentenceValues): MinutesFixedSentences {
    return { invitation: invitationSentence(values), quorumStart: quorumStartSentence(values) };
}
