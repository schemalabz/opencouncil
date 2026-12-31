import "server-only";
import { sendErrorAdminAlert, type AlertName } from '@/lib/discord-core';

/**
 * Log a failure and alert the operators, for work that no task row records
 * and no caller waits for: an image draw, the steps that a meeting write
 * runs after the response, the release that follows a summary. The alert's
 * own failure is logged and never raised, so the caller goes on.
 */
export function reportFailure({ message, error, ...alert }: AlertName & {
    /** The title of the alert. */
    source: string;
    /** For the log, before the error. */
    message: string;
    error: unknown;
    context: Record<string, string>;
}): void {
    console.error(`${message}:`, error);
    const detail = error instanceof Error ? error.message : String(error);
    sendErrorAdminAlert({ ...alert, error: detail })
        .catch((alertError) => console.error(`Failed to send the ${alert.source} alert:`, alertError));
}
