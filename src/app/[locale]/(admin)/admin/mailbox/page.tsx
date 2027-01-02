import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { holdsEmails } from '@/lib/deployment';
import { listHeldEmails } from '@/lib/email/heldEmails';
import { isStorageConfigured } from '@/lib/s3';
import { MailboxPage, MailboxWithoutStorage } from '@/components/admin/mailbox/mailbox-page';

export const metadata: Metadata = {
    title: 'Mailbox - OpenCouncil Admin',
    description: 'The emails that this deployment holds instead of sending',
};

export const dynamic = 'force-dynamic';

export default async function MailboxAdminPage({ searchParams }: { searchParams: Promise<{ before?: string | string[] }> }) {
    await withUserAuthorizedToEdit({});
    if (!holdsEmails()) notFound();
    if (!isStorageConfigured()) return <MailboxWithoutStorage />;
    const { before } = await searchParams;
    const { emails, nextBefore } = await listHeldEmails({ before: typeof before === 'string' ? before : undefined });
    return <MailboxPage emails={emails} nextBefore={nextBefore} />;
}
