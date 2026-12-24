// Centralized task configuration and types

import type { Right } from '@/lib/auth/rights';

/**
 * Controls whether generic Discord alerts (started/completed/failed) are sent
 * via sendTaskAdminAlert for a given task type.
 *
 * - 'all'  — send all lifecycle alerts (default when omitted)
 * - 'none' — suppress all generic alerts; the task's result handler
 *            is responsible for sending its own alerts
 * - 'handlerReportsSuccess' — send the started and failed alerts; the result
 *            handler sends the success alert, with what the result held
 */
export type DiscordAlertMode = 'all' | 'none' | 'handlerReportsSuccess';

/** The statuses of a task that has ended. A person stopped a `cancelled` one, and a new run can start. */
export const FINISHED_TASK_STATUSES: string[] = ['succeeded', 'failed', 'cancelled'];

export function isTaskFinished(status: string): boolean {
  return FINISHED_TASK_STATUSES.includes(status);
}

/** Why the idempotency guard blocks a new run of a pipeline task. */
export type TaskBlockedReason = 'already_succeeded' | 'already_running';

/**
 * Whether a cron can start a task again after a person cancels it.
 *
 * - 'never'       — no cron starts the type
 * - 'afterDelete' — the cancelled row holds the cron back, so it can start
 *                   the task again only once the row is deleted
 * - 'always'      — the cron starts it again with or without the row
 */
export type CronRestartMode = 'never' | 'afterDelete' | 'always';

export interface TaskConfig {
  requiredForPipeline: boolean;
  /**
   * Where the task is checked (#828): 'meeting', on its meeting, so a holder
   * of a right on the meeting's body passes; 'city', on its city only,
   * because the task takes a step that a body-level holder may not: human
   * review and the transcript it sends. 'superadmin': superadmins only,
   * because the task holds a person's voice and its outcome tells whether
   * the person consented, which is not public. A new task type does not
   * compile until it decides.
   */
  scope: 'meeting' | 'city' | 'superadmin';
  /**
   * The cancel dialog and the delete dialog tell the reader. The sentence of
   * the delete dialog names the transcription, the one 'afterDelete' type. A
   * new task type does not compile until it decides.
   */
  cronRestart: CronRestartMode;
  discordAlertMode?: DiscordAlertMode;
  /**
   * Required steps that a success of this task satisfies. fixFromMinutes
   * takes the place of the human review on a meeting that has the
   * municipality's minutes: the meeting reaches "ready" without it, and no
   * review row is written.
   */
  standsInFor?: readonly string[];
  /**
   * The task runs per highlight, per person or per poll, so two of them on
   * one meeting at the same time are expected. Every other task is one per
   * meeting: startTask refuses a second one while the first still runs.
   */
  concurrentRuns?: boolean;
}

export const TASK_CONFIG = {
  processAgenda: {
    scope: 'meeting',
    cronRestart: 'never',
    requiredForPipeline: false,
    discordAlertMode: 'handlerReportsSuccess',
  },
  transcribe: {
    scope: 'meeting',
    cronRestart: 'afterDelete',
    requiredForPipeline: true,
  },
  fixTranscript: {
    scope: 'meeting',
    cronRestart: 'never',
    requiredForPipeline: true,
  },
  fixFromMinutes: {
    requiredForPipeline: false,
    scope: 'meeting',
    cronRestart: 'never',
    standsInFor: ['humanReview'],
  },
  humanReview: {
    scope: 'city',
    cronRestart: 'never',
    requiredForPipeline: true,
  },
  summarize: {
    scope: 'meeting',
    cronRestart: 'never',
    requiredForPipeline: true,
  },
  generateHighlight: {
    scope: 'meeting',
    cronRestart: 'never',
    requiredForPipeline: false,
    concurrentRuns: true,
  },
  generateVoiceprint: {
    scope: 'superadmin',
    cronRestart: 'never',
    requiredForPipeline: false,
    concurrentRuns: true,
  },
  pollDecisions: {
    scope: 'meeting',
    cronRestart: 'always',
    requiredForPipeline: false,
    discordAlertMode: 'none',
    concurrentRuns: true,
  },
} satisfies Record<string, TaskConfig>;

// Derive MeetingTaskType from the configuration
export type MeetingTaskType = keyof typeof TASK_CONFIG;

/**
 * The task types that only a superadmin sees, replays or deletes (scope
 * 'superadmin'). The meeting's task list leaves them out for anyone else.
 */
export const SUPERADMIN_TASK_TYPES = (Object.keys(TASK_CONFIG) as MeetingTaskType[])
    .filter((type) => TASK_CONFIG[type].scope === 'superadmin');

function isMeetingTaskType(type: string): type is MeetingTaskType {
    return type in TASK_CONFIG;
}

/**
 * The authorization scope of a task, from the scope of its type (TaskConfig):
 * its meeting for a task that a body admin runs, no scope (a superadmin) for
 * a superadmin's task, and its city otherwise. The entry points that start a
 * task and the replay, read and delete paths all read it.
 */
export function taskScope(task: { type: string; cityId: string; councilMeetingId: string | null }): { cityId?: string; councilMeetingId?: string } {
    const scope = isMeetingTaskType(task.type) ? TASK_CONFIG[task.type].scope : 'city';
    if (scope === 'superadmin') return {};
    return task.councilMeetingId && scope === 'meeting'
        ? { cityId: task.cityId, councilMeetingId: task.councilMeetingId }
        : { cityId: task.cityId };
}

/** No cron starts a stored type that is no longer in TASK_CONFIG. */
function cronRestartMode(type: string): CronRestartMode {
    return isMeetingTaskType(type) ? TASK_CONFIG[type].cronRestart : 'never';
}

/** Whether a cron can start the task again while its cancelled row is there. */
export function cronRestartsCancelled(type: string): boolean {
    return cronRestartMode(type) === 'always';
}

/** Whether this row is a cancelled one that holds a cron back, so that its delete lets the cron start the task again. */
export function deleteLetsCronRestart(task: { type: string; status: string }): boolean {
    return task.status === 'cancelled' && cronRestartMode(task.type) === 'afterDelete';
}

/**
 * The right that replays a task's result, by its stored type. A voiceprint
 * has no scope (taskScope), so its `admin` right is a superadmin's. A
 * decision poll is the records keeper's, as the poll they start. Every other
 * task is the operator's.
 */
export function taskRight(type: string): Right {
    switch (type) {
        case 'generateVoiceprint':
            return 'admin';
        case 'pollDecisions':
            return 'records.edit';
        default:
            return 'tasks.run';
    }
}

/**
 * startTask throws this when the idempotency guard blocks a pipeline task.
 * A caller that chains one task after another treats it as a skip, not as a failure:
 * the meeting already has the task that the caller wanted to start.
 */
export class TaskAlreadyExistsError extends Error {
  constructor(
    readonly taskType: MeetingTaskType,
    readonly reason: TaskBlockedReason
  ) {
    super(
      reason === 'already_succeeded'
        ? `A ${taskType} task has already succeeded for this council meeting`
        : `A ${taskType} task is already running for this council meeting`
    );
    this.name = 'TaskAlreadyExistsError';
  }
}

/**
 * startTask throws this when another step of the pipeline is still running on
 * the meeting and the two must not overlap (see pipelineRules.ts). Unlike
 * TaskAlreadyExistsError it is not a skip: the caller wanted a step that is
 * not there yet, and has to wait for the blocking one.
 */
export class PipelineBusyError extends Error {
  constructor(
    readonly taskType: MeetingTaskType,
    readonly blockedBy: MeetingTaskType
  ) {
    super(`A ${blockedBy} task is still running for this council meeting; ${taskType} has to wait for it`);
    this.name = 'PipelineBusyError';
  }
}

/**
 * Returns the DiscordAlertMode for a task type.
 * Unknown task types (e.g. from DB records with stale type values) default to 'all'
 * so that generic alerts are never accidentally suppressed.
 */
export function getDiscordAlertMode(taskType: string): DiscordAlertMode {
  const config = TASK_CONFIG[taskType as MeetingTaskType] as TaskConfig | undefined;
  return config?.discordAlertMode ?? 'all';
}

// Derive core processing tasks from configuration
export const CORE_PROCESSING_TASKS = Object.entries(TASK_CONFIG)
  .filter(([_, config]) => config.requiredForPipeline)
  .map(([key]) => key as MeetingTaskType);

/**
 * The task types whose success counts as a success of `taskType`: the type
 * itself, and every type that stands in for it.
 */
export function taskTypesSatisfying(taskType: MeetingTaskType): MeetingTaskType[] {
  const standIns = (Object.entries(TASK_CONFIG) as [MeetingTaskType, TaskConfig][])
    .filter(([_, config]) => config.standsInFor?.includes(taskType))
    .map(([key]) => key);
  return [taskType, ...standIns];
}

/**
 * The task types whose success makes a transcript reviewed for its readers:
 * the human review, and fixFromMinutes, which takes its place (#876). Every
 * query that gates a transcript on the review reads this list, never the
 * literal type, so a stand-in unlocks the transcript where the review does.
 */
export const REVIEWED_TRANSCRIPT_TASK_TYPES = taskTypesSatisfying('humanReview');

// Task type for UI components
export type Task = {
  key: MeetingTaskType;
  label: string;
  completed: boolean;
  required: boolean;
};
