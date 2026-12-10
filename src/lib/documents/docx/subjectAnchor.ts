import type { MinutesSubject } from '@/lib/minutes/types';

/**
 * Whether the minutes print a section for the subject. A withdrawn subject and
 * a subject with nothing to print are in the list of subjects only, so their
 * bookmark does not exist and a page reference to it would print an error in Word.
 */
export function hasSubjectSection(subject: MinutesSubject): boolean {
    if (subject.withdrawn) return false;
    return subject.transcriptEntries.length > 0 || subject.preDiscussionEntries.length > 0 || Boolean(subject.decision) || Boolean(subject.voteResult);
}

/** The heading of a subject: «ΘΕΜΑ 3: …» for a subject of the agenda, the name alone for a subject outside it. */
export function subjectHeading(subject: MinutesSubject): string {
    if (subject.nonAgendaReason === 'outOfAgenda') return subject.name;
    return `${subject.agendaItemIndex !== null ? `ΘΕΜΑ ${subject.agendaItemIndex}` : 'ΘΕΜΑ'}: ${subject.name}`;
}

/** The bookmark of a subject's heading. A bookmark id holds letters, digits and underscores only. */
export function subjectAnchor(subjectId: string): string {
    return `subject_${subjectId.replace(/[^a-zA-Z0-9]/g, '_')}`;
}
