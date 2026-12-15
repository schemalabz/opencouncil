"use client";

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { CalendarX2, Inbox, Info, Swords } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { getLocalizedName } from '@/lib/formatters/name';
import type { CityDecisionHealth } from '@/lib/db/decisionHealth';
import { cityState } from '@/lib/db/decisionHealthState';
import { coverageBands, COVERAGE_BAND_ORDER, type CoverageBand } from '@/lib/db/decisionHealthDerive';
import { convergenceTotals, sortCities } from './convergence';
import { CityRow, type OpenRequest } from './CityRow';
import { BAND_CLASS, CoverageStrip } from './CoverageStrip';

/**
 * The shortest time between two refreshes. A reader can switch windows many
 * times in a few seconds; each refresh derives every city again on the server.
 */
const REFRESH_MIN_INTERVAL_MS = 5_000;

const LEGEND_VALUE: Record<CoverageBand, string> = {
    read: 'text-green-700', unread: '',
    ourGap: 'text-amber-700', theirGap: 'text-muted-foreground',
};

/**
 * The decisions overview: subjects converging with Diavgeia documents, then one
 * row per city sorted by how badly a human is needed. Everything below a row
 * loads on expansion; all actions except conflict resolution link out to the
 * per-meeting decisions page.
 */
export function DecisionsOverview({ cities }: { cities: CityDecisionHealth[] }) {
    const t = useTranslations('admin.decisionsOverview');
    const locale = useLocale();
    const totals = convergenceTotals(cities);
    const heroBands = coverageBands(totals);
    /** Set by the hero queue lines: which city to expand, on which filter. */
    const [openRequest, setOpenRequest] = useState<(OpenRequest & { cityId: string }) | null>(null);

    // The meeting rows open their pages in a new tab, and the work happens
    // there. Coming back to the page (from another tab or another window)
    // refreshes the page once: the server counts through the router, and the
    // open cities through `refreshKey`. One listener for the page, so ten
    // open cities cost one refresh, not ten.
    // Only a real departure counts: a click on the PDF frame of the confirm
    // sheet also takes the focus from the window, and a click back on the
    // sheet gives it back while the reader is still deciding. A departure to
    // another visible window that starts from the PDF frame is not seen: a
    // cross-origin frame tells the parent nothing. A departure to another tab
    // is seen, because the page goes hidden.
    const router = useRouter();
    const [refreshKey, setRefreshKey] = useState(0);
    const lastRefreshAt = useRef(0);
    const leftPage = useRef(false);
    useEffect(() => {
        let blurCheck: ReturnType<typeof setTimeout> | undefined;
        const onReturn = () => {
            if (!leftPage.current) return;
            leftPage.current = false;
            const now = Date.now();
            if (now - lastRefreshAt.current < REFRESH_MIN_INTERVAL_MS) return;
            lastRefreshAt.current = now;
            setRefreshKey(key => key + 1);
            router.refresh();
        };
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') leftPage.current = true;
            else onReturn();
        };
        // At `blur` the focus has not moved yet; one task later the document
        // still has it when the reader clicked into a frame of the page. The
        // check can run later than that task, after the reader came back, so
        // it reads the focus as it is when it runs.
        const onBlur = () => {
            clearTimeout(blurCheck);
            blurCheck = setTimeout(() => {
                if (!document.hasFocus()) leftPage.current = true;
            }, 0);
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('blur', onBlur);
        window.addEventListener('focus', onReturn);
        return () => {
            clearTimeout(blurCheck);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('focus', onReturn);
        };
    }, [router]);

    const inScope = cities.filter(c => c.inScope);
    const active = sortCities(inScope.filter(c => cityState(c) !== 'notStarted'));
    const notStarted = inScope.filter(c => cityState(c) === 'notStarted');
    const outOfScope = cities.filter(c => !c.inScope);
    const cityLabel = (c: CityDecisionHealth) => getLocalizedName({ name: c.cityName, name_en: c.cityNameEn }, locale);

    return (
        <div className="mx-auto max-w-5xl px-4 py-8">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-xl font-semibold">{t('title')}</h1>
                    <p className="mt-0.5 text-sm text-muted-foreground">{t('subtitle')}</p>
                </div>
                <p className="max-w-52 text-xs text-muted-foreground">{t('scopeNote')}</p>
            </div>

            {/* Ratio + queues: the coverage ratio is the page's one big
                number; the queues on the right are the counters that should
                read zero. Same visual grammar as a city row, totaled. */}
            <div className="mt-8 flex flex-wrap items-start justify-between gap-x-16 gap-y-6">
                <div className="max-w-md flex-1 basis-72">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-4xl font-light tabular-nums">{totals.linkedSubjects.toLocaleString(locale)}</span>
                        <span className="text-2xl font-light tabular-nums text-muted-foreground">/ {totals.eligibleSubjects.toLocaleString(locale)}</span>
                        <span className="text-sm text-muted-foreground">{t('hero.withDecision')}</span>
                    </div>
                    <CoverageStrip className="mt-3 h-1.5" coverage={totals} />
                    {/* The legend names the bar's bands in the bar's own order,
                        from the same strings the bar's own tooltips use. */}
                    <dl className="mt-3 space-y-1 text-sm">
                        {COVERAGE_BAND_ORDER.map(band => (
                            <div key={band} className="flex items-baseline justify-between gap-6">
                                <dt className="flex items-center gap-1.5 text-muted-foreground">
                                    <span className={`inline-block h-2 w-2 rounded-full ${BAND_CLASS[band]}`} aria-hidden />
                                    {t(`bandLabel.${band}`)}
                                    <InfoTip text={t(`bandExplain.${band}`)} />
                                </dt>
                                <dd className={`font-semibold tabular-nums ${LEGEND_VALUE[band]}`}>
                                    {heroBands[band].toLocaleString(locale)}
                                </dd>
                            </div>
                        ))}
                    </dl>
                </div>
                <div className="min-w-52">
                    <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{t('hero.pending')}</h2>
                    {(() => {
                        // The icons double as the legend for the city-row badges,
                        // and each line jumps to the first city carrying that queue.
                        const queues = [
                            { key: 'conflicts', Icon: Swords, filter: 'conflicts' as const, count: totals.conflicts, cls: 'text-amber-600', tip: null, has: (c: CityDecisionHealth) => c.conflicts > 0 },
                            { key: 'unplaced', Icon: Inbox, filter: 'unplaced' as const, count: totals.unplaced, cls: '', tip: null, has: (c: CityDecisionHealth) => c.unplacedCandidates > 0 },
                            { key: 'unplaceable', Icon: CalendarX2, filter: 'noSession' as const, count: totals.unplaceable, cls: '', tip: t('hero.unplaceableExplain'), has: (c: CityDecisionHealth) => c.unplaceable.total > 0 },
                        ].filter(q => q.count > 0);
                        return queues.length === 0 ? (
                            <p className="mt-3 text-sm text-muted-foreground">{t('hero.nonePending')}</p>
                        ) : (
                            <dl className="mt-3 space-y-1.5 text-sm">
                                {queues.map(q => (
                                    <div key={q.key} className="flex items-baseline justify-between gap-8">
                                        <dt className="flex items-center gap-1.5 text-muted-foreground">
                                            <q.Icon className="h-3.5 w-3.5 text-amber-700" aria-hidden />
                                            <button type="button" className="hover:text-foreground hover:underline"
                                                onClick={() => {
                                                    const target = active.find(q.has);
                                                    if (target) setOpenRequest({ cityId: target.cityId, filter: q.filter });
                                                }}>
                                                {t(`hero.${q.key}`)}
                                            </button>
                                            {q.tip && <InfoTip text={q.tip} />}
                                        </dt>
                                        <dd className={`font-semibold tabular-nums ${q.cls}`}>{q.count.toLocaleString(locale)}</dd>
                                    </div>
                                ))}
                            </dl>
                        );
                    })()}
                </div>
            </div>
            {/* Cities */}
            <section className="mt-10">
                <h2 className="border-b pb-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">{t('cities.title')}</h2>
                <div>
                    {active.map(c => (
                        <CityRow key={c.cityId} city={c} state={cityState(c)} label={cityLabel(c)}
                            openRequest={openRequest?.cityId === c.cityId ? openRequest : null} refreshKey={refreshKey} />
                    ))}
                </div>
            </section>

            {(notStarted.length > 0 || outOfScope.length > 0) && (
                <div className="mt-8 space-y-2 border-t pt-4 text-sm text-muted-foreground">
                    {notStarted.length > 0 && (
                        <p>
                            <span className="mr-2 text-xs font-semibold uppercase tracking-widest">{t('cities.notStarted')}: </span>
                            {notStarted.map(c => `${cityLabel(c)} (${t('subjectCount', { count: c.eligibleSubjects })})`).join(' · ')}
                        </p>
                    )}
                    {outOfScope.length > 0 && (
                        <p>
                            <span className="mr-2 text-xs font-semibold uppercase tracking-widest">{t('cities.outOfScope')}: </span>
                            {outOfScope.map(cityLabel).join(' · ')} — {t('cities.outOfScopeReason')}
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}

/** Keyboard- and touch-reachable explanation, unlike a bare title attribute. */
function InfoTip({ text }: { text: string }) {
    return (
        <TooltipProvider delayDuration={150}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button type="button" className="text-muted-foreground/70 hover:text-foreground" aria-label={text}>
                        <Info className="h-3.5 w-3.5" aria-hidden />
                    </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64 text-xs">{text}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}
