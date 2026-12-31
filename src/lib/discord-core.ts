/**
 * Discord alerting primitives: the webhook transport, the embed boilerplate and
 * the generic error alert.
 *
 * Split from `discord.ts` because this half must stay reachable from the Edge
 * runtime: `onRequestError` is compiled for edge, and evaluating Prisma there
 * throws — breaking the error handler on the path that most needs to work.
 * Keep this module free of database and other node-only imports; eslint
 * enforces it.
 */

import "server-only";
import { headers } from 'next/headers';
import { postAlert, type AlertLabel } from '@opencouncil/ui/lib/alert-webhook';
import { env } from '@/env.mjs';

export interface DiscordEmbed {
    title?: string;
    description?: string;
    color?: number;
    fields?: Array<{
        name: string;
        value: string;
        inline?: boolean;
    }>;
    timestamp?: string;
    footer?: {
        text: string;
    };
}

/**
 * The categories of an alert, each with the variable that holds the webhook of
 * its Discord channel. A category is what the reader must do, not the part of
 * the app that sends the alert. To add one, add a line here, and add its
 * variable to the schema and to `runtimeEnv` in `env.mjs`. The variable is
 * `DISCORD_WEBHOOK_URL_` and the name of the category in capitals. The tests
 * read this list. See docs/admin-alerts.md.
 */
export const ALERT_WEBHOOKS = {
    /** The system is broken or close to a limit: a developer looks at it. */
    infra: 'DISCORD_WEBHOOK_URL_INFRA',
    /**
     * One item waits for a person: there is something to do or to look at now.
     * An alert that asks nothing of anyone never goes here, or the team stops
     * reading the channel. An alert that asks only for some results chooses its
     * category from the result.
     */
    todo: 'DISCORD_WEBHOOK_URL_TODO',
    /** A routine step of a meeting ran. Nobody has to act. */
    tasks: 'DISCORD_WEBHOOK_URL_TASKS',
    /** People and accounts: who joined, asked for a city, or left. */
    growth: 'DISCORD_WEBHOOK_URL_GROWTH',
    /** Where the work of the team stands: a status to read at the start of the day. */
    operations: 'DISCORD_WEBHOOK_URL_OPERATIONS',
} as const satisfies Record<string, keyof typeof env>;

export type AlertCategory = keyof typeof ALERT_WEBHOOKS;

/**
 * What an alert reports, for the log line that each alert leaves. A list, so
 * that no text of an alert can become a kind. The category is not a part of
 * the kind: `notifications-created` can be `todo` or `tasks`.
 */
export type AlertKind =
    // Meetings and their tasks
    | 'meeting-added'
    | 'task-started' | 'task-completed' | 'task-failed'
    | 'agenda-needs-look' | 'agenda-text-failed'
    | 'transcription-not-started' | 'release-failed'
    | 'livestream-matched' | 'livestream-attempts-used-up' | 'livestream-matcher-failing' | 'livestream-needs-person'
    | 'review-completed' | 'review-status'
    | 'notifications-created' | 'notifications-not-created' | 'notifications-sent'
    | 'document-sent' | 'document-send-failed'
    | 'decision-polls-started' | 'decision-polls-completed' | 'decision-poll-refused'
    | 'minutes-held' | 'minutes-held-check-failed'
    // People and accounts
    | 'user-onboarded' | 'person-claimed' | 'account-deleted' | 'petition-received' | 'notification-signup'
    // The system
    | 'request-error'
    | 'search-failed' | 'search-hits-dropped'
    | 'places-outage'
    | 'image-lookup-failed' | 'image-generation-failed' | 'image-quota-spent' | 'image-store-failed'
    | 'voiceprint-deletion-failed'
    | 'phone-code-unusual' | 'phone-sms-failed'
    | 'rate-cap-reached' | 'rate-budget-half-used' | 'rate-limiter-degraded';

/** Where an alert goes, and what its log line says. The line holds nothing else of the alert. */
export interface AlertName extends AlertLabel {
    category: AlertCategory;
    kind: AlertKind;
}

interface DiscordWebhookPayload {
    content?: string;
    embeds?: DiscordEmbed[];
}

/**
 * Bounds how long a webhook post may hold its caller. Alerts are raised from cron
 * runs and callback handlers that await them in a loop, so an unresponsive endpoint
 * would otherwise stall real work until the platform deadline. A dropped alert costs
 * less than a stalled poll, and its log line says that it was dropped.
 */
const WEBHOOK_TIMEOUT_MS = 4000;

/**
 * Send a message to the Discord channel of its category. A category with no
 * webhook of its own uses DISCORD_WEBHOOK_URL.
 */
async function sendDiscordMessage(label: AlertName, payload: DiscordWebhookPayload): Promise<void> {
    await postAlert({
        label,
        webhookUrl: env[ALERT_WEBHOOKS[label.category]] || env.DISCORD_WEBHOOK_URL,
        payload,
        timeoutMs: WEBHOOK_TIMEOUT_MS,
    });
}

/**
 * Identifies the deployment an alert came from, and the host it arrived on.
 *
 * `NEXTAUTH_URL` names the deployment but never the realm, so `host` is what
 * tells them apart. It is ADDED, never substituted: a Host is caller-supplied
 * and the commit SHA is unset on the production build, so substituting would
 * leave a production footer holding nothing an operator can trust.
 */
function buildIdentityFooter(host?: string): DiscordEmbed['footer'] {
    const instance = env.NEXTAUTH_URL;
    const pr = instance.match(/pr-(\d+)\./)?.[1];
    const commit = env.NEXT_PUBLIC_BUILD_COMMIT_SHA;
    // A hostname cannot exceed 253 characters; anything longer is not one.
    const requestHost = host?.slice(0, 253);

    const parts = [
        pr ? `pr-${pr}` : undefined,
        commit ? `commit ${commit.slice(0, 7)}` : undefined,
        instance,
        // Omitted when it adds nothing: on a realm apex the instance already
        // names the same host.
        requestHost && requestHost !== new URL(instance).host ? `via ${requestHost}` : undefined,
    ].filter((part): part is string => Boolean(part));

    return parts.length > 0 ? { text: parts.join(' · ') } : undefined;
}

/**
 * Host of the request being served, or undefined outside a request scope —
 * `headers()` throws there, and task callbacks, cron runs and cache callbacks
 * all raise alerts. Never throws, so it is safe on an alerting path.
 */
async function currentRequestHost(): Promise<string | undefined> {
    try {
        return (await headers()).get('host') ?? undefined;
    } catch {
        return undefined;
    }
}

/**
 * Thin wrapper around sendDiscordMessage that adds the embed boilerplate.
 */
export async function sendAdminAlert({ category, kind, subject, host, ...embed }: AlertName & {
    title: string;
    description: string;
    color: number;
    fields: DiscordEmbed['fields'];
    footer?: DiscordEmbed['footer'];
    host?: string;
}): Promise<void> {
    await sendDiscordMessage({ category, kind, subject }, {
        embeds: [{
            ...embed,
            footer: embed.footer ?? buildIdentityFooter(host),
            timestamp: new Date().toISOString(),
        }],
    });
}

/** Discord embed field value limit. Truncates with an indicator when exceeded. */
export const DISCORD_FIELD_LIMIT = 1024;
export function truncateField(s: string, limit = DISCORD_FIELD_LIMIT): string {
    if (s.length <= limit) return s;
    const suffix = '\n… (truncated)';
    return s.substring(0, limit - suffix.length) + suffix;
}

/** The lines in as few field values as hold them all: a value breaks between lines, never inside one. */
export function linesToFieldValues(lines: string[], limit = DISCORD_FIELD_LIMIT): string[] {
    const values: string[] = [];
    for (const line of lines.map((text) => truncateField(text, limit))) {
        const last = values.at(-1);
        if (last !== undefined && last.length + 1 + line.length <= limit) values[values.length - 1] = `${last}\n${line}`;
        else values.push(line);
    }
    return values;
}

/**
 * Generic error alert for unexpected failures anywhere in the app.
 * Context entries are rendered as inline fields for quick triage.
 *
 * `host` names the domain the failing request arrived on, which is the only
 * thing that tells the realms apart: one deployment answers for all of them, so
 * the footer would otherwise read opencouncil.gr for every realm's errors.
 * Pass it wherever the request is in hand but `headers()` is out of scope —
 * `onRequestError` is the case that matters, since it runs after the request
 * scope has gone.
 */
export async function sendErrorAdminAlert(data: AlertName & {
    source: string;
    error: string;
    context?: Record<string, string | undefined>;
    host?: string;
}): Promise<void> {
    const contextFields = data.context
        ? Object.entries(data.context)
            .filter((entry): entry is [string, string] => entry[1] !== undefined)
            .map(([name, value]) => ({
                name,
                value: truncateField(value),
                inline: true,
            }))
        : [];

    await sendAdminAlert({
        category: data.category,
        kind: data.kind,
        subject: data.subject,
        title: `🚨 Error - ${data.source}`,
        description: truncateField(data.error),
        color: 0xff0000,
        fields: contextFields,
        host: data.host ?? await currentRequestHost(),
    });
}
