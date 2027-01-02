/** @jest-environment node */
// Every way into the mailbox, with the real guards: the pages, the attachment
// route, the test send and the MCP handlers (#1222).
const mockUser = jest.fn();
jest.mock('@/env.mjs', () => ({ env: { NEXTAUTH_URL: 'https://staging.opencouncil.gr' } }));
jest.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'admin@example.org' } }) }));
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: { user: { findUnique: () => mockUser() } } }));
jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
jest.mock('@/components/admin/mailbox/mailbox-page', () => ({ MailboxPage: () => null, MailboxWithoutStorage: () => null }));
jest.mock('@/components/admin/mailbox/held-email-view', () => ({ HeldEmailView: () => null }));
const mockStorage = jest.fn();
jest.mock('@/lib/s3', () => ({ isStorageConfigured: () => mockStorage() }));
const mockGet = jest.fn();
const mockList = jest.fn();
const mockAttachment = jest.fn();
jest.mock('@/lib/email/heldEmails', () => ({
    getHeldEmail: (...args: unknown[]) => mockGet(...args),
    listHeldEmails: (...args: unknown[]) => mockList(...args),
    getHeldAttachment: (...args: unknown[]) => mockAttachment(...args),
}));
const mockDeliver = jest.fn();
jest.mock('@/lib/email/resend', () => ({ deliverEmail: (...args: unknown[]) => mockDeliver(...args) }));

import { Realm } from '@prisma/client';
import { cityGrant, realmGrant } from '@/lib/auth/__tests__/fixtures';
import type { ActiveGrant } from '@/lib/auth/rights';
import MailboxAdminPage from '@/app/[locale]/(admin)/admin/mailbox/page';
import HeldEmailAdminPage from '@/app/[locale]/(admin)/admin/mailbox/[id]/page';
import { GET } from '@/app/api/admin/mailbox/[id]/attachments/[index]/route';
import { MailboxWithoutStorage } from '@/components/admin/mailbox/mailbox-page';
import { sendHeldEmailTest } from '@/lib/actions/heldEmails';

const EMAIL = {
    id: '1800000000000-abcdef12', sender: 'operations', to: 'clerk@example.org', cc: ['b@example.org'], replyTo: ['c@example.org'],
    subject: 'Minutes', html: '<p/>', attachments: [{ filename: 'πρακτικά.docx', contentType: 'application/docx', size: 3 }],
};
const signIn = (isSuperAdmin: boolean, administers: ActiveGrant[] = []) => mockUser.mockResolvedValue({ id: 'u1', isSuperAdmin, administers });

const openList = () => MailboxAdminPage({ searchParams: Promise.resolve({}) });
const openEmail = () => HeldEmailAdminPage({ params: Promise.resolve({ id: EMAIL.id }) });
const download = () => GET(new Request('https://staging.opencouncil.gr/x'), { params: Promise.resolve({ id: EMAIL.id, index: '0' }) });
const sendTest = () => sendHeldEmailTest(EMAIL.id, ' me@example.org ');

beforeEach(() => {
    jest.clearAllMocks();
    process.env.DEPLOYMENT_ENV = 'staging';
    mockStorage.mockReturnValue(true);
    mockGet.mockResolvedValue(EMAIL);
    mockList.mockResolvedValue({ emails: [], nextBefore: null });
    mockAttachment.mockResolvedValue({ ...EMAIL.attachments[0], bytes: Buffer.from('abc') });
    mockDeliver.mockResolvedValue({ success: true, message: 'sent' });
});
afterEach(() => { delete process.env.DEPLOYMENT_ENV; });

describe.each([
    ['an admin of a municipality', [cityGrant('athens')]],
    ['an admin of a realm', [realmGrant(Realm.greece)]],
])('%s', (_role, grants) => {
    it('reads and sends nothing', async () => {
        signIn(false, grants);
        await expect(openList()).rejects.toMatchObject({ statusCode: 403 });
        await expect(openEmail()).rejects.toMatchObject({ statusCode: 403 });
        await expect(sendTest()).rejects.toMatchObject({ statusCode: 403 });
        expect((await download()).status).toBe(403);
        for (const read of [mockGet, mockList, mockAttachment, mockDeliver]) expect(read).not.toHaveBeenCalled();
    });
});

describe('a superadmin', () => {
    beforeEach(() => signIn(true));

    it('opens the mailbox and downloads an attachment under its name', async () => {
        await openList();
        await openEmail();
        const response = await download();
        expect(response.status).toBe(200);
        expect(response.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('πρακτικά.docx')}`);
    });

    it('sends a test to the typed address only, with the attachment', async () => {
        expect(await sendTest()).toEqual({ success: true });
        expect(mockDeliver).toHaveBeenCalledTimes(1);
        const sent = mockDeliver.mock.calls[0][0];
        expect(sent).toMatchObject({ to: 'me@example.org', subject: '[TEST] Minutes', attachments: [{ filename: 'πρακτικά.docx', content: Buffer.from('abc') }] });
        expect(sent).not.toHaveProperty('cc');
        expect(sent).not.toHaveProperty('replyTo');
    });

    // The browser accepts the last two. A throw would alert the team.
    it.each(['nobody', 'me@localhost', 'name@gmail'])('refuses %s as an address, without a throw', async address => {
        expect(await sendHeldEmailTest(EMAIL.id, address)).toEqual({ success: false, invalidAddress: true });
        expect(mockDeliver).not.toHaveBeenCalled();
    });

    it.each([
        ['the email is gone', () => mockGet.mockResolvedValue(null)],
        ['an attachment is gone', () => mockAttachment.mockResolvedValue(null)],
    ])('sends no test when %s, without a throw', async (_case, arrange) => {
        arrange();
        expect(await sendTest()).toEqual({ success: false });
        expect(mockDeliver).not.toHaveBeenCalled();
    });

    it('learns that the storage keys are missing', async () => {
        mockStorage.mockReturnValue(false);
        expect((await openList()).type).toBe(MailboxWithoutStorage);
        expect((await openEmail()).type).toBe(MailboxWithoutStorage);
        for (const read of [mockList, mockGet]) expect(read).not.toHaveBeenCalled();
    });

    it('finds no mailbox on production', async () => {
        process.env.DEPLOYMENT_ENV = 'production';
        await expect(openList()).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(openEmail()).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(sendTest()).rejects.toMatchObject({ statusCode: 404 });
        expect((await download()).status).toBe(404);
        for (const read of [mockGet, mockList, mockAttachment, mockDeliver]) expect(read).not.toHaveBeenCalled();
    });
});
