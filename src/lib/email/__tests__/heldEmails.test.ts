/** @jest-environment node */
const mockEnv: Record<string, string | undefined> = {
    RESEND_API_KEY: 're_test', NEXTAUTH_URL: 'https://staging.opencouncil.gr', DO_SPACES_BUCKET: 'bucket',
};
jest.mock('@/env.mjs', () => ({ env: mockEnv }));
const mockSend = jest.fn();
jest.mock('resend', () => ({ Resend: jest.fn().mockImplementation(() => ({ emails: { send: mockSend } })) }));
// A bucket in memory. tests/integration/upload-storage.test.ts checks that the real one keeps the files private.
const mockFiles = new Map<string, Buffer>();
let mockStorageDown = false;
jest.mock('@/lib/s3', () => ({
    putPrivateObject: async (key: string, body: Buffer | string) => {
        if (mockStorageDown) throw new Error('storage down');
        mockFiles.set(key, Buffer.from(body));
    },
    readObject: async (key: string) => mockFiles.get(key) ?? null,
    listObjectKeys: async (_bucket: string, prefix: string) => {
        if (mockStorageDown) throw new Error('storage down');
        return [...mockFiles.keys()].filter(key => key.startsWith(prefix));
    },
    deleteFile: async (_bucket: string, key: string) => { mockFiles.delete(key); },
}));

import { sendEmail, sendEmailBatch } from '../resend';
import { deleteExpiredHeldEmails, getHeldAttachment, getHeldEmail, holdEmail, listHeldEmails, readableContent, startHeldEmailsSweep } from '../heldEmails';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2027-01-10T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const email = { from: 'operations' as const, to: 'clerk@example.org', subject: 'Πρακτικά', html: '<p>Καλημέρα</p>' };
const docx = Buffer.from('the minutes');

const realFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
    jest.clearAllMocks();
    mockFiles.clear();
    mockStorageDown = false;
    mockEnv.NEXTAUTH_URL = 'https://staging.opencouncil.gr';
    mockEnv.DEV_EMAIL_OVERRIDE = undefined;
    mockSend.mockResolvedValue({ data: { id: 'e1' }, error: null });
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }) });
    global.fetch = mockFetch as typeof fetch;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { delete process.env.DEPLOYMENT_ENV; });
afterAll(() => { global.fetch = realFetch; });

describe.each(['staging', 'preview', 'development'])('on %s', (deployment) => {
    beforeEach(() => { process.env.DEPLOYMENT_ENV = deployment; });

    it.each([undefined, 'dev@example.org'])('holds every email and sends none, with DEV_EMAIL_OVERRIDE %s', async (override) => {
        mockEnv.DEV_EMAIL_OVERRIDE = override;
        const result = await sendEmail({
            ...email, cc: ['a@example.org', 'b@example.org'], replyTo: 'team@example.org',
            attachments: [{ filename: 'πρακτικά.docx', content: docx, contentType: 'application/docx' }],
        });
        const batch = await sendEmailBatch([{ ...email, to: 'u1@example.org' }, { ...email, to: 'u2@example.org' }], { idempotencyKey: 'k' });

        expect(result.success).toBe(true);
        expect(batch).toEqual({ success: true, failedTos: [] });
        expect(mockSend).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();

        const { emails } = await listHeldEmails();
        expect(emails.map(held => held.to).sort()).toEqual(['clerk@example.org', 'u1@example.org', 'u2@example.org']);
        const held = emails.find(({ to }) => to === email.to)!;
        expect(held).toMatchObject({
            cc: ['a@example.org', 'b@example.org'], replyTo: ['team@example.org'], subject: 'Πρακτικά',
            from: 'OpenCouncil <operations@opencouncil.gr>',
            attachments: [{ filename: 'πρακτικά.docx', contentType: 'application/docx', size: docx.length }],
        });
        expect((await getHeldEmail(held.id))?.html).toBe(email.html);
        expect((await getHeldAttachment(held.id, 0))?.bytes).toEqual(docx);
        expect(await getHeldAttachment(held.id, 1)).toBeNull();
    });

    it('sends nothing when the storage fails, and says that the email did not go out', async () => {
        mockStorageDown = true;
        expect(await sendEmail(email)).toMatchObject({ success: false, outcome: 'rejected' });
        expect(await sendEmailBatch([email], { idempotencyKey: 'k' })).toMatchObject({ success: false, failedTos: [email.to], error: expect.any(String) });
        expect(mockSend).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

it('on production sends each email to its recipients, and holds none', async () => {
    process.env.DEPLOYMENT_ENV = 'production';
    mockEnv.DEV_EMAIL_OVERRIDE = 'dev@example.org';
    await sendEmail({ ...email, cc: 'a@example.org' });
    await sendEmailBatch([email], { idempotencyKey: 'k' });

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ to: email.to, cc: ['a@example.org'], subject: email.subject, html: email.html }));
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual([expect.objectContaining({ to: email.to, subject: email.subject })]);
    expect(mockFiles.size).toBe(0);
});

describe('the mailbox', () => {
    it('keeps an email for 7 days, and then deletes its content and its attachments', async () => {
        const attachments = [{ filename: 'a.docx', content: docx }];
        const kept = await holdEmail({ ...email, attachments }, daysAgo(6));
        const expired = await holdEmail({ ...email, attachments }, new Date(daysAgo(7).getTime() - 1));

        // Out of the mailbox at once, also before the hourly deletion
        expect((await listHeldEmails({}, NOW)).emails.map(({ id }) => id)).toEqual([kept]);
        expect(await getHeldEmail(expired, NOW)).toBeNull();

        expect(await deleteExpiredHeldEmails(NOW)).toBe(2);
        expect([...mockFiles.keys()].filter(key => key.includes(expired))).toEqual([]);
        expect([...mockFiles.keys()].filter(key => key.includes(kept))).toHaveLength(2);
    });

    it('shows no email of another deployment in the same bucket, and deletes none', async () => {
        const id = await holdEmail(email, daysAgo(8));
        const recent = await holdEmail(email, NOW);
        mockEnv.NEXTAUTH_URL = 'https://pr-7.opencouncil.dev';
        expect((await listHeldEmails({}, NOW)).emails).toEqual([]);
        expect(await getHeldEmail(recent, NOW)).toBeNull();
        expect(await deleteExpiredHeldEmails(NOW)).toBe(0);
        expect([...mockFiles.keys()].some(key => key.includes(id))).toBe(true);
    });

    it('lists the newest first, page by page', async () => {
        const ids: string[] = [];
        for (const days of [3, 2, 1]) ids.unshift(await holdEmail(email, daysAgo(days)));
        const first = await listHeldEmails({ limit: 2 }, NOW);
        expect(first.emails.map(({ id }) => id)).toEqual(ids.slice(0, 2));
        const second = await listHeldEmails({ limit: 2, before: first.nextBefore! }, NOW);
        expect(second).toMatchObject({ emails: [{ id: ids[2] }], nextBefore: null });
    });

    it('reads no file for a string that is no id', async () => {
        mockFiles.set('held-emails/staging.opencouncil.gr/../x/email.json', Buffer.from('{}'));
        expect(await getHeldEmail('../x')).toBeNull();
    });
});

it('gives an agent the text and the links of an email', () => {
    const { text, links } = readableContent({ html: '<p>Hello</p><a class="b" href="https://x.gr/a?b=1&amp;c=2">Open</a><a href="https://x.gr/a?b=1&amp;c=2">again</a>' });
    expect(text).toContain('Hello');
    expect(links).toEqual(['https://x.gr/a?b=1&c=2']);
});

it('deletes the expired emails at the start and then every hour, also after a failed delete', async () => {
    jest.useFakeTimers({ now: NOW });
    try {
        const hold = () => holdEmail({ ...email }, daysAgo(8));
        await hold();
        startHeldEmailsSweep();
        await jest.advanceTimersByTimeAsync(0);
        expect(mockFiles.size).toBe(0);

        await hold();
        mockStorageDown = true;
        await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(mockFiles.size).toBe(1);
        expect(console.error).toHaveBeenCalledTimes(1);

        mockStorageDown = false;
        await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(mockFiles.size).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
