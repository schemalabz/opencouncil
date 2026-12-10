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
