import type { CityDecisionHealth } from '@/lib/db/decisionHealth';
import { cityState } from '@/lib/db/decisionHealthState';
import { ownWork, sumCoverage, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';

/**
 * The header's aggregate figures, derived once from the per-city rows. It is a
 * coverage record like any scope, so the hero draws with the same bar the rows
 * use, plus the queue counts the bar cannot express.
 */
export interface ConvergenceTotals extends CoverageMeasures {
    unplaced: number;
    conflicts: number;
    unplaceable: number;
}

export function convergenceTotals(cities: CityDecisionHealth[]): ConvergenceTotals {
    const inScope = cities.filter(c => c.inScope);
    const sum = (f: (c: CityDecisionHealth) => number) => inScope.reduce((a, c) => a + f(c), 0);
    return {
        ...sumCoverage(inScope),
        unplaced: sum(c => c.unplacedCandidates),
        conflicts: sum(c => c.conflicts),
        unplaceable: sum(c => c.unplaceable.total),
    };
}

const STATE_ORDER = { blocked: 0, needsTriage: 1, draining: 2, notStarted: 3, drained: 4, outOfScope: 5 } as const;

/**
 * By state, then by the work that is ours: the city with the most subjects
 * waiting on us comes first within its state. Size is only the tiebreak, so a
 * large healthy city does not sit above a small one with work.
 */
export function sortCities(cities: CityDecisionHealth[]): CityDecisionHealth[] {
    return [...cities].sort((a, b) =>
        STATE_ORDER[cityState(a)] - STATE_ORDER[cityState(b)]
        || ownWork(b) - ownWork(a)
        || b.eligibleSubjects - a.eligibleSubjects);
}
