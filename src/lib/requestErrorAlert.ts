import 'server-only';
import { createHash } from 'node:crypto';
import { claimAlertWindow } from '@/lib/cache/alertWindow';
import { claimAllowance, RATE_LIMIT_KEY_PREFIX } from '@/lib/rate-limit/limiter';

/** One alert per place that throws, in this window. */
export const REQUEST_ERROR_ALERT_WINDOW_S = 10 * 60;

/**
 * The most alerts of one route type (a page, a route handler, a Server Action)
 * in a window. A caller can still vary the stack, for example with the nesting
 * of a body that React fails to decode, so the places alone are no bound. Each
 * route type has its own count: a script that calls actions cannot use up the
 * alerts of the pages. In production, one route rarely has two places in a
 * window.
 */
export const MAX_REQUEST_ERROR_ALERTS = 10;

const MAX_FRAMES = 10;

/**
 * The stack frames of an error, without its message. The message can hold
 * what the caller sent, so a key made from it would give a script a new
 * window for each request. The frame `at async Promise.all (index 3)` goes too:
 * the index is the promise that failed first, which changes from one request
 * to the next.
 */
function throwSite(error: unknown): string {
    if (!(error instanceof Error) || !error.stack) return '';
    return error.stack
        .replace(error.message, () => '')
        .split('\n')
        .filter((line) => /^\s+at (?!async Promise\.)/.test(line))
        .slice(0, MAX_FRAMES)
        .join('\n');
}

/**
 * Whether an error that reached `onRequestError` should alert now: true for
 * the first one from its place in the code in each window, up to
 * MAX_REQUEST_ERROR_ALERTS places. Past that, the limiter tells the team once
 * an hour that there are more. An error with no stack is told apart by its
 * route.
 */
export async function claimRequestErrorAlert(error: unknown, route: { routeType: string; routePath: string }): Promise<boolean> {
    const site = createHash('sha256').update(throwSite(error) || route.routePath).digest('hex').slice(0, 32);
    // The place first: a repeat must not count against the ceiling, or one error that repeats uses it up.
    if (!(await claimAlertWindow(`${RATE_LIMIT_KEY_PREFIX}:alert:request-error:${route.routeType}:${site}`, REQUEST_ERROR_ALERT_WINDOW_S))) return false;
    const ceiling = await claimAllowance('request-error-alerts', [{
        name: route.routeType,
        key: `${RATE_LIMIT_KEY_PREFIX}:request-error-alerts:${route.routeType}`,
        max: MAX_REQUEST_ERROR_ALERTS,
        windowMs: REQUEST_ERROR_ALERT_WINDOW_S * 1000,
    }]);
    return ceiling.ok;
}
