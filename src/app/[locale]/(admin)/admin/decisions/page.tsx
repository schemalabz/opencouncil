import { getAdminRealms } from '@/lib/auth';
import { getDecisionHealth } from '@/lib/db/decisionHealth';
import { DecisionsOverview } from '@/components/admin/decisions/DecisionsOverview';
import { Metadata } from 'next';

export const metadata: Metadata = {
    title: 'Decisions - OpenCouncil Admin',
    description: 'Per-city health of the decisions pipeline',
};

export const dynamic = 'force-dynamic';

export default async function DecisionsAdminPage() {
    const realms = await getAdminRealms();
    return <DecisionsOverview cities={await getDecisionHealth(realms)} />;
}
