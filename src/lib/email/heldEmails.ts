import "server-only";
import { toPlainText } from '@react-email/render';
import { env } from '@/env.mjs';
import { deleteFile, listObjectKeys, putPrivateObject, readObject } from '@/lib/s3';
import { emailFrom, type EmailSender } from '@/lib/email/senders';

/**
 * The mailbox of a deployment that does not send its emails (#1222, see
 * holdsEmails in src/lib/deployment.ts). Each email is a folder of private
 * files in the bucket, so it needs no table:
 *
 *   held-emails/{host}/{id}/email.json
 *   held-emails/{host}/{id}/attachments/{index}
 *
 * The host keeps two deployments that share a bucket apart. The id starts with
 * the moment of the email, so the keys sort by time and carry their own expiry.
 */

const ROOT = 'held-emails';
const MESSAGE_FILE = 'email.json';
const HELD_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
export const HELD_EMAILS_PAGE_SIZE = 50;

export interface EmailAttachment {
    filename: string;
    /** As Resend takes it: the bytes, or a string of base64. */
    content: Buffer | string;
    contentType?: string;
}

export interface EmailToHold {
    from: EmailSender;
    to: string;
    cc?: string | string[];
    replyTo?: string | string[];
    subject: string;
    html: string;
    text?: string;
    attachments?: EmailAttachment[];
}

export interface HeldAttachment {
    filename: string;
    contentType: string;
    size: number;
}

interface StoredEmail {
    sender: EmailSender;
    to: string;
    cc: string[];
    replyTo: string[];
    subject: string;
    html: string;
    text?: string;
    attachments: HeldAttachment[];
}

export interface HeldEmail extends StoredEmail {
    id: string;
    heldAt: Date;
    /** The `from` line that the recipient would see. */
    from: string;
}

export type HeldEmailSummary = Omit<HeldEmail, 'html' | 'text'>;

const ID = /^(\d{13})-[0-9a-f]{8}$/;

/** The moment of an id, or null for a string that is no id. */
function heldAtOf(id: string): Date | null {
    const match = ID.exec(id);
    return match && new Date(Number(match[1]));
}

const isExpired = (heldAt: Date, now: Date) => now.getTime() - heldAt.getTime() > HELD_FOR_MS;

const mailboxPrefix = () => `${ROOT}/${new URL(env.NEXTAUTH_URL).host.replace(/[^A-Za-z0-9.-]+/g, '-')}/`;
const messageKey = (id: string) => `${mailboxPrefix()}${id}/${MESSAGE_FILE}`;
const attachmentKey = (id: string, index: number) => `${mailboxPrefix()}${id}/attachments/${index}`;

const asList = (addresses: string | string[] | undefined): string[] =>
    addresses === undefined ? [] : Array.isArray(addresses) ? addresses : [addresses];

/** Keeps an email in the mailbox. Throws when the storage does not take it. */
export async function holdEmail(email: EmailToHold, now: Date = new Date()): Promise<string> {
    const id = `${now.getTime()}-${crypto.randomUUID().slice(0, 8)}`;
    const files = (email.attachments ?? []).map(({ filename, content, contentType }) => ({
        filename,
        contentType: contentType ?? 'application/octet-stream',
        bytes: typeof content === 'string' ? Buffer.from(content, 'base64') : content,
    }));
    await Promise.all(files.map((file, index) => putPrivateObject(attachmentKey(id, index), file.bytes, file.contentType)));

    const stored: StoredEmail = {
        sender: email.from,
        to: email.to,
        cc: asList(email.cc),
        replyTo: asList(email.replyTo),
        subject: email.subject,
        html: email.html,
        text: email.text,
        attachments: files.map(({ filename, contentType, bytes }) => ({ filename, contentType, size: bytes.length })),
    };
    // Last, so an email that the mailbox lists has all its attachments
    await putPrivateObject(messageKey(id), JSON.stringify(stored), 'application/json');
    return id;
}

/** One held email, or null when there is none under the id or its time is over. */
export async function getHeldEmail(id: string, now: Date = new Date()): Promise<HeldEmail | null> {
    const heldAt = heldAtOf(id);
    if (!heldAt || isExpired(heldAt, now)) return null;
    const file = await readObject(messageKey(id));
    if (!file) return null;
    const stored = JSON.parse(file.toString('utf8')) as StoredEmail;
    return { ...stored, id, heldAt, from: emailFrom(stored.sender) };
}

export async function getHeldAttachment(id: string, index: number): Promise<(HeldAttachment & { bytes: Buffer }) | null> {
    const attachment = (await getHeldEmail(id))?.attachments[index];
    const bytes = attachment && await readObject(attachmentKey(id, index));
    return bytes ? { ...attachment, bytes } : null;
}

/** The held emails, newest first. `before` is the id that the last page ended with. */
export async function listHeldEmails(
    { before, limit = HELD_EMAILS_PAGE_SIZE }: { before?: string; limit?: number } = {},
    now: Date = new Date(),
): Promise<{ emails: HeldEmailSummary[]; nextBefore: string | null }> {
    const prefix = mailboxPrefix();
    const ids = (await listObjectKeys(env.DO_SPACES_BUCKET, prefix))
        .filter(key => key.endsWith(`/${MESSAGE_FILE}`))
        .map(key => key.slice(prefix.length, -(MESSAGE_FILE.length + 1)))
        .filter(id => {
            const heldAt = heldAtOf(id);
            return heldAt !== null && !isExpired(heldAt, now) && (!before || id < before);
        })
        .sort()
        .reverse();
    const page = ids.slice(0, limit);
    const emails = (await Promise.all(page.map(id => getHeldEmail(id, now))))
        .filter(email => email !== null)
        .map(({ html: _html, text: _text, ...summary }) => summary);
    return { emails, nextBefore: ids.length > limit ? page[page.length - 1] : null };
}

export async function deleteExpiredHeldEmails(now: Date = new Date()): Promise<number> {
    const prefix = mailboxPrefix();
    const expired = (await listObjectKeys(env.DO_SPACES_BUCKET, prefix)).filter(key => {
        const heldAt = heldAtOf(key.slice(prefix.length).split('/')[0]);
        return heldAt !== null && isExpired(heldAt, now);
    });
    for (const key of expired) await deleteFile(env.DO_SPACES_BUCKET, key);
    return expired.length;
}

/**
 * Deletes the expired emails at the start of the server and then every hour,
 * because staging and the previews run no scheduled jobs.
 */
export function startHeldEmailsSweep(): void {
    const sweep = () => {
        deleteExpiredHeldEmails().catch(error => console.error('[mailbox] Could not delete the expired emails:', error));
    };
    sweep();
    setInterval(sweep, SWEEP_INTERVAL_MS).unref();
}

/** What an agent reads of an email instead of its HTML: the text and the links. */
export function readableContent(email: Pick<HeldEmail, 'html'>): { text: string; links: string[] } {
    const hrefs = [...email.html.matchAll(/<a\b[^>]*?\shref="([^"]+)"/gi)].map(match => match[1].replace(/&amp;/g, '&'));
    return { text: toPlainText(email.html), links: [...new Set(hrefs)] };
}
