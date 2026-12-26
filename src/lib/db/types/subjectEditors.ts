import type { Subject } from '@prisma/client';

/** Who of the office added or edited a subject. No page shows it, so no read of a whole subject returns it. */
export type SubjectEditorIds = 'createdById' | 'editedById';
type Editors = Pick<Subject, SubjectEditorIds>;

/** The columns of a Subject that a page gets. */
export type SubjectColumns = Omit<Subject, SubjectEditorIds>;

/** A subject without its editor ids, for a query that includes every column. */
export function omitEditorIds<T extends Editors>(row: T): Omit<T, SubjectEditorIds> {
    const { createdById: _createdById, editedById: _editedById, ...rest } = row;
    return rest;
}

/** `omitEditorIds` for a subject and the subject it was discussed in. */
export function withoutEditorIds<T extends Editors & { discussedIn: Editors | null }>(
    row: T,
): Omit<T, SubjectEditorIds | 'discussedIn'> & { discussedIn: Omit<NonNullable<T['discussedIn']>, SubjectEditorIds> | null } {
    const { createdById: _createdById, editedById: _editedById, discussedIn, ...rest } = row;
    return { ...rest, discussedIn: discussedIn && omitEditorIds<NonNullable<T['discussedIn']>>(discussedIn) };
}
