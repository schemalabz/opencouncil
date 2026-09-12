import { withUserAuthorizedToEdit } from '@/lib/auth';
import { getDecisionHealth } from '@/lib/db/decisionHealth';
import { countDecisionReadIssuesByMeeting } from '@/lib/db/decisions';
import { DecisionsOverview } from '@/components/admin/decisions/DecisionsOverview';
import { Metadata } from 'next';

export const metadata: Metadata = {
    title: 'Decisions - OpenCouncil Admin',
    description: 'Per-city health of the decisions pipeline',
};

export const dynamic = 'force-dynamic';

export default async function DecisionsAdminPage() {
    await withUserAuthorizedToEdit({});
    const [cities, readIssues] = await Promise.all([
        getDecisionHealth(),
        countDecisionReadIssuesByMeeting(),
    ]);
    return <DecisionsOverview cities={cities} readIssues={readIssues} />;
}
