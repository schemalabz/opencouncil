/**
 * The Bird SMS channel: the request and the reading of its answer, shared by
 * the main app (the phone verification code) and Notis (the SMS fallback).
 * Two senders, one rule: a message is sent when Bird answers 2xx with a
 * message id and no immediate failure status.
 */

export function birdSmsEndpoint(workspaceId: string, channelId: string): string {
    return `https://api.bird.com/workspaces/${workspaceId}/channels/${channelId}/messages`;
}

export function birdSmsPayload(phone: string, text: string) {
    return {
        receiver: { contacts: [{ identifierValue: phone }] },
        body: { type: 'text', text: { text } },
    };
}

export type BirdSmsReceipt =
    | { sent: true; messageId: string }
    /** `retryable`: the same send may succeed later (5xx, 408, 429). */
    | { sent: false; reason: string; retryable: boolean };

/** 5xx, 408 and 429 say "later", not "never". */
export function isRetryableBirdStatus(status: number): boolean {
    return status >= 500 || status === 408 || status === 429;
}

/**
 * Bird's free text with any phone number hidden: the reason goes to logs and
 * operator alerts, which must not carry a number. Seven digits or more, with
 * the spaces, dashes and plus a number is written with, read as one.
 */
export function redactPhones(text: string): string {
    return text.replace(/\+?(?:\d[\s().-]?){7,}\d/g, '[number]');
}

/**
 * The first value that holds text: a number, or a string that is not blank.
 * Bird can answer with an empty field, and `??` stops at an empty string, so
 * the field after it, which holds the reason, would never be read.
 */
export function firstText(...values: unknown[]): string | undefined {
    for (const value of values) {
        if (typeof value === 'number') return String(value);
        if (typeof value === 'string' && value.trim() !== '') return value;
    }
    return undefined;
}

type BirdEnvelope = { id?: unknown; status?: unknown; code?: unknown; message?: unknown; detail?: unknown; title?: unknown; details?: unknown };

function envelopeOf(body: unknown): BirdEnvelope | null {
    return typeof body === 'object' && body !== null ? (body as BirdEnvelope) : null;
}

const MAX_DETAIL_FIELDS = 10;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The field names in Bird's `details`, two levels deep (`template.parameters`),
 * without their values. For a 422 they name the field that Bird refused. A
 * value can hold the reader's number or text, so it never goes in.
 */
function detailFields(details: unknown): string[] {
    if (!isPlainObject(details)) return [];
    return Object.entries(details).flatMap(([key, value]) =>
        isPlainObject(value) && Object.keys(value).length > 0
            ? Object.keys(value).map(inner => `${key}.${inner}`)
            : [key],
    );
}

/**
 * The reason of a Bird answer with an error status, for logs, operator alerts
 * and a stored failure reason. It is Bird's own code and message, and the
 * field names in its `details`, never the raw body: Bird can repeat the
 * request in the body, with the number, the reader's name and the text.
 * `body` is the parsed JSON, or null when there was none.
 */
export function birdErrorReason(status: number, body: unknown): string {
    const envelope = envelopeOf(body);
    const said = [firstText(envelope?.code), firstText(envelope?.message, envelope?.detail, envelope?.title)]
        .filter((part): part is string => part !== undefined)
        .map(redactPhones)
        .join(' — ');
    const fields = detailFields(envelope?.details);
    const listed = fields.slice(0, MAX_DETAIL_FIELDS).map(redactPhones).join(', ');
    const details = fields.length === 0
        ? ''
        : ` (details: ${listed}${fields.length > MAX_DETAIL_FIELDS ? `, … ${fields.length - MAX_DETAIL_FIELDS} more` : ''})`;
    return said || details ? `HTTP ${status}:${said ? ` ${said}` : ''}${details}` : `HTTP ${status}`;
}

/** The reason of a 2xx answer that carries an immediate failure status, or null for any other answer. */
export function birdRejectionReason(body: unknown): string | null {
    const envelope = envelopeOf(body);
    if (envelope?.status !== 'failed' && envelope?.status !== 'rejected') return null;
    return redactPhones(firstText(envelope.detail, envelope.title) ?? `Bird status: ${envelope.status}`);
}

/** What Bird's answer says about the SMS. `body` is the parsed JSON, or null when there was none. */
export function readBirdSmsReceipt(status: number, body: unknown): BirdSmsReceipt {
    if (status < 200 || status >= 300) {
        return { sent: false, reason: birdErrorReason(status, body), retryable: isRetryableBirdStatus(status) };
    }
    // A 2xx body can still carry an immediate failure status.
    const rejection = birdRejectionReason(body);
    if (rejection !== null) return { sent: false, reason: rejection, retryable: false };
    // Sent means Bird's own receipt: a message id. A 2xx without one (a
    // proxy's error page) is not a send.
    const envelope = envelopeOf(body);
    if (typeof envelope?.id !== 'string') {
        return { sent: false, reason: `HTTP ${status}, no message id`, retryable: false };
    }
    return { sent: true, messageId: envelope.id };
}
