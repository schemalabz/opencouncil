import type { ExtractedDecisionData } from '@/lib/apiTypes';

/**
 * The rules of the get_decision_reading answer. Pure, so they unit-test
 * without a database.
 */

/**
 * The fields of a stored reading that the answer leaves out: the texts (the
 * excerpt and the references are long, and the PDF holds them; the summary is
 * the reader's own words); the copies of the document fields; whether the
 * answer came from the cache of the task server; and the fields that older
 * readers wrote and nothing reads.
 */
const OMITTED_FIELDS: readonly string[] = [
    'subjectId', 'excerpt', 'references', 'summary', 'fromCache',
    'diavgeiaTitle', 'diavgeiaPublishDate', 'diavgeiaProtocolNumber',
    'presentMemberIds', 'absentMemberIds', 'absentForVoteIds', 'protocolNumber',
] satisfies readonly (keyof ExtractedDecisionData)[];

/**
 * What the reader stored from one page, as the reader wrote it: the roll call,
 * the member list of the decision, the stated changes with their sentences,
 * the vote phrase, the count, the named votes, and how each name matched a
 * person. Null for a value that is not a stored reading. The field names are
 * those of ExtractedDecisionData. A field that this function does not know
 * passes through, so a field that a later reader adds needs no change here.
 */
export function readingFacts(extraction: unknown): Record<string, unknown> | null {
    if (extraction === null || typeof extraction !== 'object' || Array.isArray(extraction)) return null;
    return Object.fromEntries(Object.entries(extraction).filter(([field]) => !OMITTED_FIELDS.includes(field)));
}

/** One row of a subject: a person and what the row says of that person. */
interface PersonValue { personId: string; value: string }

/**
 * Whether two sets of rows of one subject state the same thing: the same
 * people, each with the same value. The order does not count. A set in which
 * a row repeats states the same thing as no other set.
 */
export function sameRows(a: readonly PersonValue[], b: readonly PersonValue[]): boolean {
    const keysA = distinctKeys(a);
    const keysB = distinctKeys(b);
    return keysA !== null && keysB !== null && keysA.size === keysB.size && [...keysA].every(key => keysB.has(key));
}

/** The keys of the rows, or null when a row repeats. */
function distinctKeys(rows: readonly PersonValue[]): Set<string> | null {
    const keys = new Set(rows.map(row => `${row.personId}\u0000${row.value}`));
    return keys.size === rows.length ? keys : null;
}
