import { postAlert } from "@opencouncil/ui/lib/alert-webhook";
import { env } from "@/env.mjs";

/** A stalled webhook must never become a stalled caller: the janitor raises
 *  alarms next to a database lock, and the poller inside a tick. */
const WEBHOOK_TIMEOUT_MS = 5_000;

/**
 * The categories of an alert, each with the variable that holds the webhook of
 * its channel. They are the categories of the main app that Notis uses: see
 * docs/admin-alerts.md. To add one, add a line here, and add its variable to
 * the schema and to `runtimeEnv` in `env.mjs`. The guide names the other places.
 */
export const ALERT_WEBHOOKS = {
  /** Notis is broken: a developer looks at it. */
  infra: "NOTIS_ALERT_WEBHOOK_URL",
  /** One item waits for a person. An alert that asks nothing of anyone never goes here. */
  todo: "NOTIS_ALERT_WEBHOOK_URL_TODO",
} as const satisfies Record<string, keyof typeof env>;

export type AlertCategory = keyof typeof ALERT_WEBHOOKS;

/** Post one line to the webhook of the category (e.g. Discord), when one is
 *  set. A category with no webhook of its own uses NOTIS_ALERT_WEBHOOK_URL.
 *  Writes one [alert] line with the result: docs/admin-alerts.md.
 *  Never throws, and never waits longer than WEBHOOK_TIMEOUT_MS. */
async function post(category: AlertCategory, scope: string, message: string, emoji: string): Promise<void> {
  await postAlert({
    // The scope is the only name that an alarm has. The line of alert(), or of
    // the caller of notify(), comes next to this one and tells the rest.
    label: { category, kind: `notis-${scope}`, subject: null },
    webhookUrl: env[ALERT_WEBHOOKS[category]] || env.NOTIS_ALERT_WEBHOOK_URL,
    // An alert can quote text from outside, such as an error message. An
    // «@everyone» in it must not ping the channel, so Discord parses no
    // mention at all.
    payload: {
      content: `${emoji} notis ${scope}: ${message}`,
      allowed_mentions: { parse: [] },
    },
    timeoutMs: WEBHOOK_TIMEOUT_MS,
  });
}

/**
 * Operational alarm: always the error log, plus the webhook of its category
 * (e.g. Discord) when configured. Never throws — an alarm about a failure must
 * not mask the failure itself — and never waits longer than WEBHOOK_TIMEOUT_MS.
 */
export async function alert(category: AlertCategory, scope: string, message: string, emoji = "🚨"): Promise<void> {
  console.error(`[notis:${scope}] ${message}`);
  await post(category, scope, message, emoji);
}

/**
 * Operational news that is not a failure, such as a support request that a
 * reader opened. It goes to the webhook of its category, and the log gets only
 * the result of the post: the caller writes the line that says what happened.
 * Never throws, the same as alert().
 */
export async function notify(category: AlertCategory, scope: string, message: string, emoji = "📮"): Promise<void> {
  await post(category, scope, message, emoji);
}
