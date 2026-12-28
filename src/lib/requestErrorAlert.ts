import 'server-only';
import { createHash } from 'node:crypto';
import { claimAlertWindow } from '@/lib/cache/alertWindow';
import { RATE_LIMIT_KEY_PREFIX } from '@/lib/rate-limit/limiter';

/** One alert per place that throws, in this window. */
export const REQUEST_ERROR_ALERT_WINDOW_S = 10 * 60;

const MAX_FRAMES = 10;

/**
 * The stack frames of an error, without its message. The message can hold
 * what the caller sent, so a key made from it would give a script a new
 * window for each request.
 */
function throwSite(error: unknown): string {
    if (!(error instanceof Error) || !error.stack) return '';
    return error.stack
        .replace(error.message, () => '')
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
        .slice(0, MAX_FRAMES)
        .join('\n');
}

/**
 * Whether an error that reached `onRequestError` should alert now: true for
 * the first one from its place in the code in each window. An error with no
 * stack is told apart by its route.
 */
export async function claimRequestErrorAlert(error: unknown, route: { routeType: string; routePath: string }): Promise<boolean> {
    const site = createHash('sha256').update(throwSite(error) || route.routePath).digest('hex').slice(0, 32);
    return claimAlertWindow(`${RATE_LIMIT_KEY_PREFIX}:alert:request-error:${route.routeType}:${site}`, REQUEST_ERROR_ALERT_WINDOW_S);
}
