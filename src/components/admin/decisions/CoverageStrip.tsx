"use client";

import { useLocale, useTranslations } from 'next-intl';
import { bandCauses, coverageBands, COVERAGE_BAND_ORDER, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';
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
 * so every band explains itself on hover and on keyboard focus. A touch does
 * not open the tooltip (Radix ignores touch pointers on a trigger), so on a
 * touch screen the explanation is out of reach. The counts stay in the bar's
 * aria-label.
 *
 * A band that more than one cause draws in lists each cause with its count:
 * the causes of our gap each need a different action.
 */
export function CoverageStrip({ coverage, surplus = 0, className }: {
    coverage: CoverageMeasures;
    /**
     * Loose documents beyond the subjects that lack one. It means the meeting
     * holds more decisions than the agenda has room for, so the agenda is
     * probably missing items rather than the documents being wrong.
     */
    surplus?: number;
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
                            {COVERAGE_BAND_ORDER.map(band => {
                                const causes = bandCauses(band);
                                return (
                                    <li key={band}>
                                        <b>{bands[band].toLocaleString(locale)} {t(`bandLabel.${band}`)}</b> — {t(`bandExplain.${band}`)}
                                        {causes.length > 1 && bands[band] > 0 && (
                                            <ul className="mt-0.5 list-disc pl-4">
                                                {causes.map(cause => (
                                                    <li key={cause}>
                                                        {t(`bandCause.${cause}`, { count: coverage.unmatchedTaxonomy[cause] })}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
            <SurplusMark surplus={surplus} />
        </span>
    );
}

/** The `+N` mark: more waiting documents than subjects without a decision. */
export function SurplusMark({ surplus }: { surplus: number }) {
    const t = useTranslations('admin.decisionsOverview');
    const locale = useLocale();
    if (surplus <= 0) return null;
    return (
        <TooltipProvider delayDuration={150}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button type="button"
                        className="shrink-0 text-[10px] font-semibold leading-none text-amber-700">
                        <span aria-hidden>+{surplus.toLocaleString(locale)}</span>
                        <span className="sr-only">{t('meetings.surplusExplain', { count: surplus })}</span>
                    </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64 text-xs">{t('meetings.surplusExplain', { count: surplus })}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}
