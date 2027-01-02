import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { holdsEmails } from '@/lib/deployment';
import { getHeldEmail } from '@/lib/email/heldEmails';
import { isStorageConfigured } from '@/lib/s3';
import { HeldEmailView } from '@/components/admin/mailbox/held-email-view';
import { MailboxWithoutStorage } from '@/components/admin/mailbox/mailbox-page';

export const metadata: Metadata = {
    title: 'Mailbox - OpenCouncil Admin',
};

export const dynamic = 'force-dynamic';

export default async function HeldEmailAdminPage({ params }: { params: Promise<{ id: string }> }) {
    await withUserAuthorizedToEdit({});
    if (!holdsEmails()) notFound();
    if (!isStorageConfigured()) return <MailboxWithoutStorage />;
    const email = await getHeldEmail((await params).id);
    if (!email) notFound();
    return <HeldEmailView email={email} />;
}
