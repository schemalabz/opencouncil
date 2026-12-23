import type { DiscussionStatus } from '@prisma/client';
import type { MinutesData, MinutesTranscriptEntry } from './types';

/**
 * The class of a speech: the `DiscussionStatus` of its first utterance, or
 * `CROSS_SUBJECT` for a speech between the two notes of a discussion that
 * belongs to another subject.
 */
export type Classification = DiscussionStatus | 'CROSS_SUBJECT';

/** The classes that the preview of the minutes shows a superadmin, in the order of its legend. */
export const CLASSIFICATIONS = [
    { key: 'SUBJECT_DISCUSSION', label: 'SUBJECT_DISCUSSION', color: '#dbeafe' },
    { key: 'VOTE', label: 'VOTE', color: '#dcfce7' },
    { key: 'PROCEDURAL_VOTE', label: 'PROCEDURAL_VOTE', color: '#fef9c3' },
    { key: 'ATTENDANCE', label: 'ATTENDANCE', color: '#f3e8ff' },
    { key: 'OTHER', label: 'OTHER / null', color: '#f3f4f6' },
    { key: 'CROSS_SUBJECT', label: 'Cross-subject', color: '#fecaca' },
] as const satisfies readonly { key: Classification; label: string; color: string }[];

// A bookmark name holds letters, digits and underscores. The number keeps each
// name different in the document.
const markName = (classification: Classification, number: number) => `cls_${classification}_${number}`;

/**
 * The CSS selector of the marks of one class in the pages that the browser
 * drew, where a bookmark is an element with the name as its id. It selects by
 * the start of the name, so no class can have a name that starts with the
 * name of another class and an underscore. A test holds this.
 */
export const markSelector = (classification: Classification) => `[id^="cls_${classification}_"]`;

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

/**
 * The same minutes, with a bookmark on each speech that names its class. The
 * document that a municipality receives never has these bookmarks: only the
 * preview of a superadmin asks for them.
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
            return { ...entry, bookmark: markName(classificationOf(entry.debugStatus, inCrossSubject), marks++) };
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
