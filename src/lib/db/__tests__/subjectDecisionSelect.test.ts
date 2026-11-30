/** @jest-environment node */
import { Prisma } from '@prisma/client';
import { subjectDecisionSelect } from '@/lib/db/types/decision';

describe('subjectDecisionSelect', () => {
    // A column added to Decision must be listed here, or it silently drops out of
    // every meeting, subject and search payload. These stay out on purpose: the
    // stored reading, what only the entry of the office reads, and the user ids.
    const LEFT_OUT: string[] = ['extraction', 'entryPicks', 'decisionNumberSetByOffice', 'createdById', 'enteredById'];

    it('lists every Decision column except the ones that no page reads', () => {
        const columns = Object.values(Prisma.DecisionScalarFieldEnum).filter(c => !LEFT_OUT.includes(c));
        expect(Object.keys(subjectDecisionSelect).sort()).toEqual([...columns].sort());
    });
});
