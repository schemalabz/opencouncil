import { meetingHasDocument, replaceDerivedRows, replaceEntryVotes } from '@/lib/db/derivationFacts';
import { deriveMeetingFacts } from './deriveMeetingFacts';
import { ISSUE_STAGES } from './issueCatalogue';
import { loadDerivationInput } from './load';
import { resolveRollCall } from './resolveSession';
import type { DerivationInput, DerivationOutput, DerivedVoteRow, Issue } from './types';

/** The votes that the office's picks name, on the subjects it entered. */
function entryVotesOf(input: DerivationInput, output: DerivationOutput): { subjectIds: string[]; votes: DerivedVoteRow[] } {
    const entered = new Set(input.entries.map(e => e.subjectId));
    return { subjectIds: [...entered], votes: output.votes.filter(v => v.origin === 'stated' && entered.has(v.subjectId)) };
}

/**
 * Replace the meeting's derived rows (source = decision), per subject and per
 * meeting, with the output, and the votes that the office named (source = manual).
 */
export async function applyDerivation(input: DerivationInput, output: DerivationOutput, taskId: string | null = null): Promise<void> {
    const entryVotes = entryVotesOf(input, output);
    const named = new Set(entryVotes.votes);
    await replaceDerivedRows(
        { cityId: input.cityId, meetingId: input.meetingId },
        input.subjects.map(s => s.id),
        output.attendance.map(a => ({ subjectId: a.subjectId, personId: a.personId, status: a.status })),
        output.votes.filter(v => !named.has(v))
            .map(v => ({ subjectId: v.subjectId, personId: v.personId, voteType: v.voteType })),
        output.rollCall.map(r => ({ personId: r.personId, status: r.status })),
        output.events,
        taskId,
        entryVotes,
    );
}

/**
 * Why this meeting must not be written, or null when it may be.
 *
 * The write replaces every decision-sourced row of the meeting at once, so a
 * run over an incomplete input does not degrade the rows, it empties them. Two
 * inputs cannot produce the meeting's rows:
 *
 * - **A document without stored facts whose subject holds vote rows.** A
 *   meeting whose documents were read before facts were stored gains a newly
 *   published, extracted document on an ordinary incremental poll, and deriving
 *   then would rebuild that one subject and blank the older ones: their votes
 *   came from a reading that was never kept, so nothing can write them again. A
 *   re-poll fills the rest; until it does, the stored rows stand. Attendance is
 *   not what the guard protects: it is replayed from the meeting's roll call and
 *   events, so a row of it can always be written again. A document that was
 *   never read and holds no votes has nothing to lose: its attendance derives
 *   like any subject's, no vote is derived for it, and it is an issue on its own
 *   subject (`UNREAD_DOCUMENT`) — which is why the guard reads votes and not
 *   attendance, or the rows one run writes for that subject would refuse the
 *   next. A meeting with no facts at all is never written. A subject the office
 *   entered takes its rows from the entry, so its page does not count here.
 * - **No roll call.** Neither the pages resolve one — none prints one, or no
 *   roll call has a strict majority — nor another source states one. Presence
 *   is a replay of the roll call, so an empty one derives nobody present
 *   anywhere — again not a correction of the stored rows but their deletion.
 *   Once the last document of the meeting is unlinked, that deletion is the
 *   correction: `deriveAndPersist` then clears the rows, because no document
 *   stands behind them.
 */
export function derivationSkipIssue(input: DerivationInput): Issue | null {
    // A page of a subject the office entered is never the source of its rows, so
    // the page being unread loses nothing; and a meeting with an entry has facts.
    const entered = new Set(input.entries.map(e => e.subjectId));
    const unread = input.documents.filter(d => !d.hasExtraction && !entered.has(d.subjectId));
    const holdsVotes = new Set(input.subjectIdsWithStoredVotes);
    const noFactsAtAll = unread.length === input.documents.length && input.entries.length === 0;
    if (unread.length > 0 && (noFactsAtAll || unread.some(d => holdsVotes.has(d.subjectId)))) {
        return {
            code: 'NO_STORED_FACTS', source: null,
            params: { missing: unread.length, total: input.documents.length },
        };
    }
    const resolved = resolveRollCall(input);
    if (resolved.rollCall.length === 0 && input.rollCall.length === 0) {
        return { code: 'NO_ROLL_CALL', source: null, params: { reason: resolved.missing ?? 'noRollCall' } };
    }
    return null;
}

/** Whether the input is one the derivation must not write; `derivationSkipIssue` says why. */
export function hasNothingToDeriveFrom(input: DerivationInput): boolean {
    return derivationSkipIssue(input) !== null;
}

/**
 * The issue that refused the write, when an output of `deriveAndPersist` or of
 * `explainMeeting` is a refusal. Only `derivationSkipIssue` raises a code of the
 * `write` step, so the code says it.
 */
export function writeRefusal(output: DerivationOutput): Issue | null {
    return output.issues.find(issue => ISSUE_STAGES[issue.code].includes('write')) ?? null;
}

export async function deriveAndPersist(cityId: string, meetingId: string, taskId: string | null = null): Promise<DerivationOutput> {
    const input = await loadDerivationInput(cityId, meetingId);
    const skip = derivationSkipIssue(input);
    if (skip) {
        // With no document left, the rows of source `decision` state the attendance of
        // a removed one, and the office could not enter its own (`saveAttendance`).
        // A withdrawn subject is not in the input, so the database is asked.
        if (input.documents.length === 0 && !(await meetingHasDocument(cityId, meetingId))) {
            await applyDerivation(input, deriveMeetingFacts(input), taskId);
            return { attendance: [], votes: [], rollCall: [], events: [], issues: [skip] };
        }
        // The refusal protects the rows of the documents. The votes that the office
        // named come from its entry, so they are written also before a roll call exists.
        if (input.entries.length > 0) await replaceEntryVotes(entryVotesOf(input, deriveMeetingFacts(input)));
        return { attendance: [], votes: [], rollCall: [], events: [], issues: [skip] };
    }
    const output = deriveMeetingFacts(input);
    await applyDerivation(input, output, taskId);
    return output;
}

/** Read-only: what the derivation would produce now (issues and origins for the page). */
export async function explainMeeting(cityId: string, meetingId: string): Promise<DerivationOutput> {
    const input = await loadDerivationInput(cityId, meetingId);
    // The page describes the rows a write would leave, so a refusal is reported
    // as itself rather than as rows nothing stored.
    const skip = derivationSkipIssue(input);
    if (skip) return { attendance: [], votes: [], rollCall: [], events: [], issues: [skip] };
    return deriveMeetingFacts(input);
}
