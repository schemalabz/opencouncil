"use client";

import { useLocale, useTranslations } from 'next-intl';
import { coverageBands, COVERAGE_BAND_ORDER, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/** The band colours, shared with the hero legend. */
export const BAND_CLASS = {
    read: 'bg-green-600',
    unread: 'bg-green-600/40',
    ourGap: 'bg-amber-500/70',
    theirGap: 'bg-muted-foreground/20',
} as const;

/**
 * The coverage bar the hero and every row share. Four bands over one
 * denominator, the scope's eligible subjects.
 *
 * The two gap bands are the point. A subject we can still act on and a
 * subject for which the poll found no act are not the same thing, so they get
 * different colours. "No act found" covers only the Diavgeia units we poll,
 * and the explanation says so. The bar is a tooltip trigger that takes focus,
 * so every band explains itself to a mouse, a keyboard and a touch alike, and
 * the bar needs no ledger of counts beside it.
 */
export function CoverageStrip({ coverage, className }: {
    coverage: CoverageMeasures;
    className?: string;
}) {
    const t = useTranslations('admin.decisionsOverview');
    const locale = useLocale();
    const bands = coverageBands(coverage);
    const pct = (n: number) => coverage.eligibleSubjects === 0 ? 0 : (100 * n) / coverage.eligibleSubjects;
    const present = COVERAGE_BAND_ORDER.filter(band => bands[band] > 0);
    const summary = present
        .map(band => `${bands[band].toLocaleString(locale)} ${t(`bandLabel.${band}`)}`)
        .join(' · ');

    return (
        <span className="flex items-center gap-1.5">
            <TooltipProvider delayDuration={150}>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <span role="img" aria-label={summary} tabIndex={0}
                            className={`flex flex-1 overflow-hidden rounded-full bg-muted outline-offset-2 ${className ?? 'h-1'}`}>
                            {COVERAGE_BAND_ORDER.map(band => (
                                <i key={band} className={BAND_CLASS[band]} style={{ width: `${pct(bands[band])}%` }} />
                            ))}
                        </span>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-72 text-xs">
                        <ul className="space-y-1">
                            {COVERAGE_BAND_ORDER.map(band => (
                                <li key={band}>
                                    <b>{bands[band].toLocaleString(locale)} {t(`bandLabel.${band}`)}</b> — {t(`bandExplain.${band}`)}
                                </li>
                            ))}
                        </ul>
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
        </span>
    );
}
