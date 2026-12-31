/**
 * The form of a meeting in the log line of an alert (docs/admin-alerts.md).
 *
 * Apart from `discord-core.ts`, which loads the environment and which tests
 * replace with a fake: a caller of `reportFailure` needs neither to name its
 * meeting, and a fake cannot stand in for the form.
 */

/** Satisfied structurally by every alert payload of `discord.ts`. */
export type MeetingRef = { cityId: string; meetingId: string };

/**
 * A meeting as the subject of an alert, for its log line. `part` names what
 * in the meeting has the problem, when the kind alone does not say it.
 */
export function meetingSubject(ref: MeetingRef, part?: string): string {
    return [ref.cityId, ref.meetingId, ...(part ? [part] : [])].join('/');
}
