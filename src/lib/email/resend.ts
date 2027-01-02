import "server-only";
import { Resend } from 'resend';
import { env } from '@/env.mjs';
import { emailFrom, type EmailSender } from '@/lib/email/senders';
import { holdEmail, type EmailAttachment } from '@/lib/email/heldEmails';
import { isMachineAccountAddress } from '@/lib/auth/machineAccounts';
import { holdsEmails } from '@/lib/deployment';

export interface EmailTag {
    name: string;
    value: string;
}

interface EmailParams {
    from: EmailSender;
    to: string;
    cc?: string | string[];
    replyTo?: string | string[];
    subject: string;
    html: string;
    text?: string;
    attachments?: EmailAttachment[];
    tags?: EmailTag[];
}

export interface BatchEmailItem {
    from: EmailSender;
    to: string;
    replyTo?: string | string[];
    subject: string;
    html: string;
    text?: string;
    tags?: EmailTag[];
}

export interface BatchEmailResult {
    success: boolean;
    failedTos: string[];
    error?: string;
}

/** Resend's per-call batch cap. `sendEmailInBatches` chunks to it. */
const RESEND_BATCH_LIMIT = 100;

/**
 * Pause between successive batch calls. Resend's batch endpoint allows about
 * two requests per second, and a fast round trip alone is not enough spacing.
 */
const RESEND_BATCH_INTERVAL_MS = 500;

/**
 * The result of one email. A failure says whether the provider refused the
 * email (`rejected`: it did not go out) or whether the outcome is `unknown`:
 * the provider failed, or its answer was lost, and the email may have gone out.
 */
export type SendEmailResult =
    | { success: true; message: string }
    | { success: false; message: string; outcome: 'rejected' | 'unknown' };

export async function sendEmail(params: EmailParams): Promise<SendEmailResult> {
    // Every app email passes here, and a machine account has no mailbox.
    if (isMachineAccountAddress(params.to)) {
        console.log('📧 Skipped an email to a machine account');
        return { success: true, message: 'Skipped: machine account' };
    }
    const cc = params.cc && [params.cc].flat().filter(address => !isMachineAccountAddress(address));
    const email = { ...params, cc };

    if (!holdsEmails()) return deliverEmail(email);

    // The caller goes on as if the email went out, so a tester can finish the
    // flow. When the mailbox cannot take it, the email is lost and the caller
    // hears so: it never goes to the provider instead.
    try {
        const id = await holdEmail(email);
        console.log(`📧 Held an email in the mailbox: ${id}`);
        return { success: true, message: 'Held in the mailbox' };
    } catch (error) {
        console.error('Failed to hold an email in the mailbox:', error);
        return { success: false, message: 'Failed to hold the email', outcome: 'rejected' };
    }
}

/**
 * Hands one email to the provider, in every deployment. Only sendEmail calls it
 * on production, and only the test send of the mailbox elsewhere
 * (src/lib/actions/heldEmails.ts). Everything else calls sendEmail.
 */
export async function deliverEmail({ from, ...email }: EmailParams): Promise<SendEmailResult> {
    const resend = new Resend(env.RESEND_API_KEY);
    try {
        const result = await resend.emails.send({
            ...email,
            from: emailFrom(from),
        });

        if (result.error) {
            // The name is a fixed code; the message can quote an address.
            console.error(`Failed to send email (${result.error.statusCode ?? 'no status'}): ${result.error.name}`);
            // The SDK reports a 5xx answer, and a request that got no answer at
            // all, as these two. Every other error is a 4xx refusal.
            const unknown = result.error.name === 'application_error' || result.error.name === 'internal_server_error';
            return { success: false, message: 'Failed to send email', outcome: unknown ? 'unknown' : 'rejected' };
        }

        console.log('Email sent successfully:', result);
        return { success: true, message: 'Email sent successfully' };
    } catch (error) {
        console.error('Failed to send email:', error);
        return { success: false, message: 'Failed to send email', outcome: 'unknown' };
    }
}

/**
 * Send up to 100 emails in a single Resend batch call. Returns a summary so
 * the caller can aggregate across multiple chunks. The `idempotencyKey`
 * dedupes retries for 24h on Resend's side — pass a deterministic key derived
 * from the batch's content + recipients, not a fresh UUID.
 *
 * Caller is responsible for chunking — a request bigger than 100 items is
 * rejected up-front rather than silently truncated.
 */
export async function sendEmailBatch(
    allItems: BatchEmailItem[],
    opts: { idempotencyKey: string },
): Promise<BatchEmailResult> {
    // As in sendEmail: a machine account has no mailbox.
    const items = allItems.filter((item) => !isMachineAccountAddress(item.to));
    if (items.length === 0) return { success: true, failedTos: [] };
    if (items.length > RESEND_BATCH_LIMIT) {
        return {
            success: false,
            failedTos: items.map((i) => i.to),
            error: `Batch size ${items.length} exceeds Resend limit of ${RESEND_BATCH_LIMIT}`,
        };
    }

    if (holdsEmails()) {
        const held = await Promise.allSettled(items.map((item) => holdEmail(item)));
        const failedTos = items.filter((_, i) => held[i].status === 'rejected').map((i) => i.to);
        const firstFailure = held.find((result) => result.status === 'rejected');
        if (firstFailure) console.error(`Failed to hold ${failedTos.length} emails in the mailbox:`, firstFailure.reason);
        console.log(`📧 Held ${items.length - failedTos.length} emails in the mailbox`);
        return {
            success: failedTos.length === 0,
            failedTos,
            // The storage is down, so the caller may try the whole batch again
            ...(failedTos.length === items.length ? { error: 'The mailbox did not take the emails' } : {}),
        };
    }

    // Resend's HTTP API uses snake_case (`reply_to`); the SDK exposes camelCase
    // (`replyTo`). We use the SDK for one-shot sends and direct fetch here, so
    // translate just before serializing.
    const payload = items.map(({ from, replyTo, ...rest }) => ({
        ...rest,
        from: emailFrom(from),
        ...(replyTo !== undefined ? { reply_to: replyTo } : {}),
    }));

    // Hit the batch endpoint directly: the pinned SDK (4.0.0) doesn't expose
    // an idempotency-key option, but Resend's HTTP API supports it via the
    // Idempotency-Key header.
    try {
        const response = await fetch('https://api.resend.com/emails/batch', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${env.RESEND_API_KEY}`,
                'Content-Type': 'application/json',
                'Idempotency-Key': opts.idempotencyKey,
                // Permissive mode: send the valid items in the batch and report
                // invalid ones individually via a top-level `errors[]`.
                'x-batch-validation': 'permissive',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            // The body can quote addresses, so the log names the status only.
            console.error(`Resend batch send failed (${response.status})`);
            return {
                success: false,
                failedTos: items.map((i) => i.to),
                error: `Resend batch returned ${response.status}`,
            };
        }

        // Permissive mode response shape:
        //   { data: [{ id }, ...], errors: [{ index, message }, ...] }
        // `data` lists only successes; `errors[].index` points back at the
        // original input position, which is how we recover the failed `to`.
        const body = await response.json().catch(() => ({}));
        const errors: Array<{ index: number; message?: string }> =
            Array.isArray(body?.errors) ? body.errors : [];
        const failedTos = errors
            .map((e) => (typeof e.index === 'number' ? items[e.index]?.to : undefined))
            .filter((to): to is string => to !== undefined);
        if (failedTos.length > 0) {
            console.error(`Resend batch reported errors for items ${errors.map((e) => e.index).join(', ')}`);
        }
        return { success: failedTos.length === 0, failedTos };
    } catch (error) {
        console.error('Resend batch send threw:', error);
        return {
            success: false,
            failedTos: items.map((i) => i.to),
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
}

/**
 * Send any number of emails through `sendEmailBatch`: chunk to Resend's limit,
 * send the chunks in order, and pause between calls.
 *
 * `onBatch` runs after each chunk, before the next one is sent, so a caller
 * records each outcome before the next send starts. Each caller derives its own
 * idempotency key and maps the result to its own records.
 */
export async function sendEmailInBatches<T>(
    items: T[],
    options: {
        toEmail: (item: T) => BatchEmailItem;
        idempotencyKey: (batch: T[]) => string;
        onBatch: (batch: T[], result: BatchEmailResult) => Promise<void> | void;
    },
): Promise<void> {
    for (let i = 0; i < items.length; i += RESEND_BATCH_LIMIT) {
        if (i > 0) {
            await new Promise((resolve) => setTimeout(resolve, RESEND_BATCH_INTERVAL_MS));
        }
        const batch = items.slice(i, i + RESEND_BATCH_LIMIT);
        const result = await sendEmailBatch(batch.map(options.toEmail), {
            idempotencyKey: options.idempotencyKey(batch),
        });
        await options.onBatch(batch, result);
    }
}
