import { withUserAuthorizedToEdit } from '@/lib/auth';
import { getDecisionHealth } from '@/lib/db/decisionHealth';
import { DecisionsOverview } from '@/components/admin/decisions/DecisionsOverview';
import { Metadata } from 'next';

export const metadata: Metadata = {
    title: 'Decisions - OpenCouncil Admin',
    description: 'Per-city health of the decisions pipeline',
};

export const dynamic = 'force-dynamic';

export default async function DecisionsAdminPage() {
    await withUserAuthorizedToEdit({});
    return <DecisionsOverview cities={await getDecisionHealth()} />;
}
