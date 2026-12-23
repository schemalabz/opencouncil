import type { DocumentKind, Prisma } from '@prisma/client';
import { layoutSchema, templateBlocksSchema } from '@/lib/zod-schemas/documentTemplate';
import type { Layout } from './layouts';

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
        { type: 'signatures' },
    ],
};

/** The document of each kind as the code defines it: what a send with no template of its own carries. */
export const BUILT_IN_TEMPLATES = {
    transcript: TRANSCRIPT_TEMPLATE,
    minutes: MINUTES_TEMPLATE,
} as const satisfies Record<DocumentKind, DocumentTemplate>;

/** A row of the DocumentTemplate table, as far as a render reads it. */
export interface StoredTemplate {
    name: string;
    layout: string;
    blocks: Prisma.JsonValue;
}

/**
 * The document of a send: the template that a superadmin gave it, or the
 * document of its kind. No other code reads a send with no template, so the
 * documents of today need no row in the database.
 */
export function templateOf(kind: DocumentKind, stored: StoredTemplate | null | undefined): DocumentTemplate {
    if (!stored) return BUILT_IN_TEMPLATES[kind];
    return { name: stored.name, layout: layoutSchema.parse(stored.layout), blocks: templateBlocksSchema.parse(stored.blocks) };
}
