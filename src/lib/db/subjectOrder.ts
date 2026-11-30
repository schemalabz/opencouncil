import { Prisma } from '@prisma/client';

/**
 * The agenda order of a meeting's subjects: by section, the unsectioned first;
 * by item, the out-of-agenda subjects last; then by name.
 */
export const SUBJECT_AGENDA_ORDER = [
    { agendaSectionIndex: { sort: 'asc', nulls: 'first' } },
    { agendaItemIndex: { sort: 'asc', nulls: 'last' } },
    { name: 'asc' },
] as const satisfies Prisma.SubjectOrderByWithRelationInput[];

/**
 * The order in which the subjects of a meeting were added. An out-of-agenda
 * subject has no number, so this order is the only one it has. Without it, the
 * database returns the rows as they are stored, and an update can move a row.
 * Each read whose subjects reach `orderRecordSubjects` or `orderedMinutesSubjects`
 * uses it. The id decides between subjects with one time of creation.
 */
export const SUBJECT_ADDED_ORDER = [{ createdAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.SubjectOrderByWithRelationInput[];
