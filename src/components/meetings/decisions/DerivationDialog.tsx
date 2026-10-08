"use client";

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger, useSelectedTab } from '@/components/ui/tabs';
import { SeverityDot } from '@/components/meetings/decisions/auditGlossary';
import {
    DERIVATION_STAGES, ISSUE_SEVERITY, ISSUE_STAGES, codesForStage,
    type DerivationStage, type IssueSeverity,
} from '@/lib/derivation/issueCatalogue';

/**
 * How a fact gets from the Diavgeia PDF to the πρακτικά, in the six steps
 * `DERIVATION_STAGES` names: what each step keeps from the source, what it
 * computes from that, and what it can leave unanswered.
 *
 * The whole structure is read off `issueCatalogue.ts` — which codes a step
 * lists, each code's severity dot, and the «και στο βήμα X» marker on a code
 * two steps raise. A hand-written list here would be a second copy of the
 * catalogue that nothing keeps honest, and the first code added to the
 * derivation would go silently missing from its own explanation.
 *
 * Superadmin content: the page renders it only for one, so nothing here
 * re-derives that.
 *
 * It takes no meeting. Per-step counts of this meeting's issues were tried and
 * removed: issues are never stored — `explainMeeting()` recomputes them on every
 * read, so the numbers existed only while the page was open — the rail's issues
 * card already counts them per code, and a two-step code counts under both
 * steps, so the column could not be summed. This page explains the machine; the
 * meeting's own state is read on the page behind it.
 *
 * @translationNamespace admin.decisionsPage
 */
export function DerivationDialog({ open, onOpenChange }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations('admin.decisionsPage');
    const bold = (chunks: React.ReactNode) => <strong className="font-semibold">{chunks}</strong>;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* A fixed height, not a maximum: the tabs differ in length, and a
                centred dialog that resized would move its tabs under the pointer. */}
            <DialogContent align="start" className="max-w-3xl h-[min(90vh,46rem)] flex flex-col">
                <Tabs local defaultValue="steps" className="flex min-h-0 flex-1 flex-col gap-3">
                    <DialogHeader>
                        <div className="flex items-start justify-between gap-4">
                            <DialogTitle>{t('derivation.title')}</DialogTitle>
                            <span className="mt-1 shrink-0 text-[10px] font-extrabold uppercase tracking-[.14em] text-[hsl(var(--orange))]/70">
                                {t('derivation.superadminOnly')}
                            </span>
                        </div>
                        <DialogDescription>{t('derivation.subtitle')}</DialogDescription>
                    </DialogHeader>

                    {/* Three tabs, so a reader who came for the πρακτικά or the audit
                        line does not scroll past six steps to reach it. */}
                    <TabsList className="shrink-0">
                        <TabsTrigger value="steps">{t('derivation.tabs.steps')}</TabsTrigger>
                        <TabsTrigger value="minutes">{t('derivation.tabs.minutes')}</TabsTrigger>
                        <TabsTrigger value="line">{t('derivation.tabs.line')}</TabsTrigger>
                    </TabsList>

                    <div className="flex-1 overflow-y-auto min-h-0">
                        <TabsContent value="steps" className="mt-0 space-y-3">
                            {/* The one rule the five steps are an application of: it is
                                what makes the per-step split mean anything, so it sits
                                above them rather than inside step 0. */}
                            <div className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs leading-relaxed text-foreground/80">
                                <p>{t.rich('derivation.rule', { b: bold })}</p>
                                <p className="mt-1.5">{t('derivation.ruleWhy')}</p>
                            </div>

                            <div className="flex flex-col gap-2">
                                {DERIVATION_STAGES.map((stage, index) => (
                                    <section key={stage} className="rounded-xl border bg-background px-3.5 py-3">
                                        <div className="flex items-start gap-3">
                                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-bold text-muted-foreground">
                                                {index}
                                            </span>
                                            <div className="min-w-0 grow">
                                                <h3 className="text-[13px] font-semibold">{t(`derivation.stages.${stage}.name`)}</h3>
                                                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                                                    {t(`derivation.stages.${stage}.what`)}
                                                </p>
                                            </div>
                                        </div>

                                        {/* The write step states and derives nothing — it
                                            only persists — so it carries no strip. */}
                                        {t.has(`derivation.stages.${stage}.stated`) && (
                                            <div className="mt-2.5 flex flex-col gap-2 sm:ml-9 sm:flex-row">
                                                <StripBox
                                                    label={t('derivation.stated')}
                                                    dot={<span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" aria-hidden />}
                                                    text={t(`derivation.stages.${stage}.stated`)}
                                                />
                                                <StripBox
                                                    label={t('derivation.derived')}
                                                    dot={<span className="h-1.5 w-1.5 rounded-full border border-dashed border-muted-foreground/60" aria-hidden />}
                                                    text={t(`derivation.stages.${stage}.derived`)}
                                                />
                                            </div>
                                        )}

                                        <div className="mt-2.5 flex flex-col gap-1.5 sm:ml-9">
                                            <div className="text-[10px] font-extrabold uppercase tracking-[.04em] text-muted-foreground">
                                                {t(`derivation.stages.${stage}.codesLabel`)}
                                            </div>
                                            {codesForStage(stage).map(code => (
                                                <div key={code} className="flex items-start gap-2">
                                                    <SeverityDot severity={ISSUE_SEVERITY[code]} className="mt-[5px]" />
                                                    <div className="min-w-0">
                                                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                                            <span className="text-xs">{t(`issues.codes.${code}`)}</span>
                                                            {ISSUE_STAGES[code].filter(other => other !== stage).map(other => (
                                                                <span key={other} className="rounded-[4px] border px-1 text-[10px] text-muted-foreground">
                                                                    {t('derivation.alsoAtStep', { n: DERIVATION_STAGES.indexOf(other) })}
                                                                </span>
                                                            ))}
                                                        </div>
                                                        <p className="mt-px text-[11px] leading-relaxed text-muted-foreground">
                                                            {t(`derivation.why.${stage}.${code}`)}
                                                        </p>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </section>
                                ))}
                            </div>
                        </TabsContent>

                        <TabsContent value="minutes" className="mt-0">
                            <MinutesAttendance />
                        </TabsContent>
                        <TabsContent value="line" className="mt-0">
                            <LineKinds />
                        </TabsContent>
                    </div>

                    <ReadingRulesFooter />
                </Tabs>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Where the body's reading rules enter the steps. It speaks of steps 0, 1 and
 * 3, so it shows under the steps tab only.
 *
 * @translationNamespace admin.decisionsPage
 */
function ReadingRulesFooter() {
    const t = useTranslations('admin.decisionsPage');
    const bold = (chunks: React.ReactNode) => <strong className="font-semibold">{chunks}</strong>;
    const selected = useSelectedTab();
    if (selected !== 'steps') return null;
    return (
        <div className="shrink-0 border-t pt-2 text-[11px] leading-relaxed text-muted-foreground">
            {t.rich('derivation.footer', { b: bold })}
        </div>
    );
}

/** The parts of the πρακτικά's roll call, in the order the πρακτικά print them; `noRollCall` is the meeting without one. */
const MINUTES_PARTS = ['composition', 'committee', 'president', 'changes', 'noRollCall'] as const;

/**
 * What the πρακτικά print from the rows the write step saved. The steps end at
 * those rows, and the ΣΥΝΘΕΣΗ count is where a reader meets them: a member the
 * decisions do not name, or whose name did not match, is missing from it, and
 * the roster does not put them back. `buildRollCall` and `getMinutesData` are
 * the rules these lines describe.
 *
 * @translationNamespace admin.decisionsPage
 */
function MinutesAttendance() {
    const t = useTranslations('admin.decisionsPage');
    const titleId = useId();
    const bold = (chunks: React.ReactNode) => <strong className="font-semibold text-foreground">{chunks}</strong>;
    return (
        <section aria-labelledby={titleId} className="rounded-xl border bg-background px-3.5 py-3">
            <h3 id={titleId} className="text-[13px] font-semibold">{t('derivation.minutes.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('derivation.minutes.intro')}</p>
            <ul className="mt-2.5 flex list-disc flex-col gap-1.5 pl-4">
                {MINUTES_PARTS.map(key => (
                    <li key={key} className="text-[11px] leading-relaxed text-muted-foreground">
                        {t.rich(`derivation.minutes.${key}`, { b: bold })}
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** What the audit line can say, in the order `auditSignalFor` prefers; `none` is the subject with no line. */
const LINE_KINDS = ['issues', 'inferred', 'named', 'none'] as const;
type LineKind = typeof LINE_KINDS[number];

/** The dot the line wears for each: an issue's own severity varies, so the one shown is a warning's. */
const LINE_KIND_DOT: Record<LineKind, IssueSeverity | null> = { issues: 'warning', inferred: 'info', named: 'info', none: null };

/**
 * What the audit line under a subject can say, in the order it prefers
 * (`auditSignalFor`). The steps above list only issue codes, and the line says
 * two things that are not issues — the votes nobody named, and the votes every
 * one of which was named — which a reader otherwise meets with no explanation.
 * The dot beside each is the colour the line gives it.
 *
 * @translationNamespace admin.decisionsPage
 */
function LineKinds() {
    const t = useTranslations('admin.decisionsPage');
    const titleId = useId();
    const bold = (chunks: React.ReactNode) => <strong className="font-semibold text-foreground">{chunks}</strong>;
    return (
        <section aria-labelledby={titleId} className="rounded-xl border bg-background px-3.5 py-3">
            <h3 id={titleId} className="text-[13px] font-semibold">{t('derivation.lineKinds.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('derivation.lineKinds.intro')}</p>
            <ul className="mt-2.5 flex flex-col gap-1.5">
                {LINE_KINDS.map(key => (
                    <li key={key} className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
                        {LINE_KIND_DOT[key]
                            ? <SeverityDot severity={LINE_KIND_DOT[key]} className="mt-[5px]" />
                            : <span className="mt-[5px] h-1.5 w-1.5 shrink-0" aria-hidden />}
                        <span>{t.rich(`derivation.lineKinds.${key}`, { b: bold })}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** One half of a step's «Δηλώνεται / Συνάγεται» strip. */
function StripBox({ label, dot, text }: { label: string; dot: React.ReactNode; text: string }) {
    return (
        <div className="flex-1 rounded-lg border bg-muted/30 px-2.5 py-2">
            <div className="mb-1 flex items-center gap-1.5">
                {dot}
                <span className="text-[10px] font-extrabold uppercase tracking-[.04em] text-muted-foreground">{label}</span>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{text}</p>
        </div>
    );
}
