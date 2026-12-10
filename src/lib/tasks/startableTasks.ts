/**
 * The tasks an administrator starts by hand: the pipeline steps of the admin
 * page, and the decisions poll of the decisions page. Kept apart from
 * startMeetingTask.ts, which reaches the database: the MCP tool schema needs
 * only this list.
 */
import type { MeetingTaskType } from './types';

export const STARTABLE_MEETING_TASKS = ['processAgenda', 'transcribe', 'fixTranscript', 'fixFromMinutes', 'summarize', 'pollDecisions'] as const satisfies readonly MeetingTaskType[];
export type StartableMeetingTask = (typeof STARTABLE_MEETING_TASKS)[number];

export type MeetingTaskRequest =
    | { type: 'processAgenda'; agendaUrl?: string; force?: boolean }
    | { type: 'transcribe'; videoUrl?: string; force?: boolean; fast?: boolean }
    | { type: 'fixTranscript'; force?: boolean }
    | { type: 'fixFromMinutes'; municipalMinutesUrl?: string; force?: boolean }
    | { type: 'summarize'; additionalInstructions?: string; force?: boolean }
    // A poll repeats without force, so startMeetingTask ignores it, and the
    // start_task schema refuses force: true.
    | { type: 'pollDecisions'; lookupAdas?: string[]; force?: boolean };

/** The most ΑΔΑ values that one poll fetches outside its scope. */
export const MAX_LOOKUP_ADAS = 50;
