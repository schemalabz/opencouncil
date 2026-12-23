import type { MinutesData, MinutesTranscriptEntry } from './types';

/**
 * The classes that the preview of the minutes shows a superadmin, in the order
 * of its legend. A speech has the `DiscussionStatus` of its first utterance.
 * `CROSS_SUBJECT` is a speech between the two notes of a discussion that
 * belongs to another subject.
 */
export const CLASSIFICATIONS = [
    { key: 'SUBJECT_DISCUSSION', label: 'SUBJECT_DISCUSSION', color: '#dbeafe' },
    { key: 'VOTE', label: 'VOTE', color: '#dcfce7' },
    { key: 'PROCEDURAL_VOTE', label: 'PROCEDURAL_VOTE', color: '#fef9c3' },
    { key: 'ATTENDANCE', label: 'ATTENDANCE', color: '#f3e8ff' },
    { key: 'OTHER', label: 'OTHER / null', color: '#f3f4f6' },
    { key: 'CROSS_SUBJECT', label: 'Cross-subject', color: '#fecaca' },
] as const;

export type Classification = typeof CLASSIFICATIONS[number]['key'];

/** The start of the name of each bookmark of `markClassification`. */
export const MARK_PREFIX = 'cls_';

/** The class of a speech from the status of its first utterance. */
export function classificationOf(status: string | null | undefined, inCrossSubject: boolean): Classification {
    if (inCrossSubject) return 'CROSS_SUBJECT';
    switch (status) {
        case 'SUBJECT_DISCUSSION':
        case 'VOTE':
        case 'PROCEDURAL_VOTE':
        case 'ATTENDANCE':
            return status;
        default:
            return 'OTHER';
    }
}

/** The class that a bookmark of `markClassification` names, or null for any other bookmark. */
export function classificationOfMark(name: string): Classification | null {
    if (!name.startsWith(MARK_PREFIX)) return null;
    const key = name.slice(MARK_PREFIX.length, name.lastIndexOf('_'));
    return CLASSIFICATIONS.find(classification => classification.key === key)?.key ?? null;
}

/**
 * The same minutes, with a bookmark on each speech that names its class. The
 * document that a municipality receives never has these bookmarks: only the
 * preview of a superadmin asks for them. A bookmark name holds letters, digits
 * and underscores, and the number keeps each name different in the document.
 */
export function markClassification(data: MinutesData): MinutesData {
    let marks = 0;
    const mark = (entries: MinutesTranscriptEntry[]): MinutesTranscriptEntry[] => {
        let inCrossSubject = false;
        return entries.map(entry => {
            if (entry.type === 'cross-subject') {
                inCrossSubject = entry.direction === 'start';
                return entry;
            }
            return { ...entry, bookmark: `${MARK_PREFIX}${classificationOf(entry.debugStatus, inCrossSubject)}_${marks++}` };
        });
    };

    return {
        ...data,
        preambleEntries: mark(data.preambleEntries),
        subjects: data.subjects.map(subject => ({
            ...subject,
            preDiscussionEntries: mark(subject.preDiscussionEntries),
            transcriptEntries: mark(subject.transcriptEntries),
        })),
        epilogueEntries: mark(data.epilogueEntries),
    };
}
