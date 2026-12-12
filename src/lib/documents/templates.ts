import type { Layout } from './docx/layout';

/** A document: its blocks in the order of the print, and for each block the value of its choices. */
export interface DocumentTemplate {
    /** What the document is, in Greek. The properties of the file hold it. */
    name: string;
    layout: Layout;
    blocks: { type: string; settings?: Record<string, string> }[];
}

/** The transcript that a body receives. */
export const TRANSCRIPT_TEMPLATE: DocumentTemplate = {
    name: 'Απομαγνητοφώνηση',
    layout: 'plain',
    blocks: [
        { type: 'transcriptTitlePage' },
        { type: 'transcript' },
    ],
};

/** The minutes that a body receives. */
export const MINUTES_TEMPLATE: DocumentTemplate = {
    name: 'Πρακτικά Συνεδρίασης',
    layout: 'book',
    blocks: [
        { type: 'minutesTitlePage' },
        { type: 'rollCall' },
        { type: 'attendanceChanges' },
        { type: 'discussionOrder' },
        { type: 'subjectList' },
        { type: 'preamble' },
        { type: 'subjects' },
        { type: 'epilogue' },
    ],
};
