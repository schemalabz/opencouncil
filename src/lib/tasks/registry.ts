import { handleTranscribeResult } from './transcribe';
import { handleSummarizeResult } from './summarize';
import { handleFixTranscriptResult } from './fixTranscriptInternal';
import { handleFixFromMinutesResult } from './fixFromMinutesInternal';
import { handleProcessAgendaResult } from './processAgenda';
import { handleGenerateVoiceprintResult } from './generateVoiceprintInternal';
import { handleGenerateHighlightResult } from './generateHighlight';
import { handlePollDecisionsResult, checkBatchCompletionAndAlert } from './pollDecisions';

// Task handler registry - maps task types to their result handlers
export type TaskResultHandler = (taskId: string, result: any, options?: { force?: boolean }) => Promise<void>;

export const taskHandlers: Record<string, TaskResultHandler> = {
    transcribe: handleTranscribeResult,
    summarize: handleSummarizeResult,
    fixTranscript: handleFixTranscriptResult,
    fixFromMinutes: handleFixFromMinutesResult,
    processAgenda: handleProcessAgendaResult,
    generateVoiceprint: handleGenerateVoiceprintResult,
    generateHighlight: handleGenerateHighlightResult,
    pollDecisions: handlePollDecisionsResult,
};

// Hooks called after a task reaches a terminal state (succeeded, failed or cancelled).
// Runs once the DB status is settled, so the hook always sees the correct final
// state: from handleTaskUpdate, or from startTask when the start call of a
// cancelled task failed. Used by task types that need post-terminal coordination
// (e.g., batch completion detection for pollDecisions).
export type TaskTerminalHook = (taskId: string, taskCreatedAt: Date) => Promise<void>;

export const taskTerminalHooks: Partial<Record<string, TaskTerminalHook>> = {
    pollDecisions: checkBatchCompletionAndAlert,
};

