"use client";

import type * as React from 'react';
import { useTranslations } from 'next-intl';
import { FileText, Download, Loader2, RefreshCw } from 'lucide-react';
import { CtaButton } from '@/components/ui/cta-button';
import { RailCard } from '@/components/ui/rail-card';
import { cn } from '@/lib/utils';
import type { MissingValue } from '@/lib/minutes/types';

/** One line on what the minutes will carry: green when nothing is missing, amber for a gap, grey (`quiet`) for a gap that asks nothing of the reader. */
function ReadinessLine({ text, hint, quiet }: { text: string; hint?: string; quiet?: boolean }) {
    return (
        <div className="flex items-start gap-2">
            <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', quiet ? 'bg-muted-foreground/50' : hint ? 'bg-amber-500' : 'bg-green-600')} aria-hidden />
            <div className="min-w-0">
                <p className={cn('text-xs font-medium', quiet ? 'text-foreground' : hint ? 'text-amber-700' : 'text-green-700')}>{text}</p>
                {hint && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</p>}
            </div>
        </div>
    );
}

/** The rail's minutes card: what the document will say, then the ways to get
 * it — a preview, the DOCX a municipality files as its own record, and, in
 * audit mode, a re-run of the derivation over the facts already stored.
 * No fetching — the page owns the minutes data, the counts and every request.
 *
 * The readiness lines are a statement, never a warning: a subject with no
 * decision is normal, and the clerk is being told what the printed minutes
 * will carry, not that the meeting is wrong. A decision that nobody read has
 * its own line, because the clerk cannot fill it in. They therefore count the minutes
 * snapshot, which is what the preview and the DOCX render — never the
 * decisions payload, which answers a different request. */
export function MinutesCard({ available, onPreview, onExport, previewDisabled, readiness, readsDecisions, toRead, isSuperAdmin, missingValues = [], onRederive, isRederiving, showRederive, send }: {
    /** False for an authority that gets no minutes (authorityHasDocument): the card then says so, and offers no document. */
    available: boolean;
    onPreview: () => void;
    onExport: () => void;
    previewDisabled: boolean;
    /** Counted off the minutes snapshot by `minutesReadiness`. Null while the
     * minutes have not loaded, or failed to: the card then offers the buttons
     * and says nothing about the document, rather than describing it from the
     * decisions payload, which is a different request and can be older. */
    readiness: { subjects: number; undecided: number; unpublished: number; unread: number } | null;
    /** A poll reads this body's decisions. Without it, a new poll is no answer to an unread one. */
    readsDecisions: boolean;
    /** The unread decisions that wait for the reader to ask for their reading
     * (`linksToRead`), a part of `readiness.unread`. The rest wait for us. */
    toRead: number;
    /** The gap of an unread decision is ours: only a superadmin is told to act on it. */
    isSuperAdmin: boolean;
    /** The values that the fixed sentences of the document print without
     * (`missingFixedValues`). Each sentence prints without the phrase of such
     * a value, so the card names the value: no other place says it. */
    missingValues?: MissingValue[];
    onRederive: () => void;
    isRederiving: boolean;
    /** Only a superadmin in audit mode re-derives. A decision edit re-derives
     * its meeting on its own; the button is staff repair for the changes that
     * do not, which `rederiveHint` names. */
    showRederive: boolean;
    /** Where the minutes stand with the back office, and the send by hand. Absent when the body does not send its minutes. */
    send?: React.ReactNode;
}) {
    const tPage = useTranslations('admin.decisionsPage');
    const t = useTranslations('admin.adminActions');
    const tSentences = useTranslations('admin.MinutesFixedSentences');

    const hasSubjects = readiness !== null && readiness.subjects > 0;
    // The two counts come from two requests, so one can be a moment older.
    const unreadOurs = Math.max(0, (readiness?.unread ?? 0) - toRead);

    const rederive = showRederive && (
        <div>
            <CtaButton variant="text" arrow={false} disabled={isRederiving} onClick={onRederive}>
                {isRederiving
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <RefreshCw className="h-4 w-4" />}
                {tPage('rederive')}
            </CtaButton>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{tPage('rederiveHint')}</p>
        </div>
    );

    if (!available) {
        return (
            <RailCard title={tPage('rail.minutesTitle')}>
                <p className="text-xs leading-snug text-muted-foreground">{tPage('rail.regionMinutes')}</p>
                {rederive && <div className="mt-3">{rederive}</div>}
            </RailCard>
        );
    }

    return (
        <RailCard title={tPage('rail.minutesTitle')}>
            {readiness === null ? null : hasSubjects ? (
                <div className="space-y-2">
                    {readiness.undecided > 0 && (
                        <ReadinessLine text={tPage('rail.minutesUndecided', { n: readiness.undecided })} hint={tPage('rail.minutesUndecidedHint', { n: readiness.undecided })} />
                    )}
                    {readiness.unpublished > 0 && (
                        <ReadinessLine text={tPage('rail.minutesUnpublished', { n: readiness.unpublished })} hint={tPage('rail.minutesUnpublishedHint')} />
                    )}
                    {toRead > 0 && <ReadinessLine text={tPage('rail.minutesToRead', { n: toRead })} hint={tPage('rail.minutesToReadHint')} />}
                    {unreadOurs > 0 && !isSuperAdmin && (
                        <ReadinessLine quiet text={tPage('rail.minutesProcessing', { n: unreadOurs })} hint={tPage('rail.minutesProcessingHint', { n: unreadOurs })} />
                    )}
                    {unreadOurs > 0 && isSuperAdmin && (
                        <ReadinessLine
                            text={tPage('rail.minutesUnread', { n: unreadOurs })}
                            hint={tPage(readsDecisions ? 'rail.minutesUnreadHint' : 'rail.minutesUnreadNoRulesHint', { n: unreadOurs })}
                        />
                    )}
                    {readiness.undecided === 0 && readiness.unpublished === 0 && unreadOurs === 0 && toRead === 0 && <ReadinessLine text={tPage('rail.minutesAllDecided')} />}
                </div>
            ) : (
                <p className="text-xs leading-snug text-muted-foreground">{t('minutes.noSubjects')}</p>
            )}

            {missingValues.length > 0 && (
                <div className="mt-3 text-[11px] leading-snug text-muted-foreground">
                    <p>{tSentences('title')}</p>
                    <ul className="mt-0.5 list-disc pl-4">
                        {missingValues.map(value => <li key={value}>{tSentences(`values.${value}`)}</li>)}
                    </ul>
                </div>
            )}

            {/* The city pages' call to action: the export solid, the two quieter
                actions as CtaButton's own text variant beside it. */}
            <div className="mt-3 flex flex-col gap-2">
                <CtaButton variant="text" arrow={false} disabled={previewDisabled || !hasSubjects} onClick={onPreview}>
                    <FileText className="h-4 w-4" />
                    {tPage('previewMinutes')}
                </CtaButton>
                <CtaButton arrow={false} className="w-full" onClick={onExport}>
                    <Download className="h-4 w-4" />
                    {tPage('exportDocx')}
                </CtaButton>
                {rederive}
            </div>

            <p className="mt-2.5 text-[11px] leading-snug text-muted-foreground">{tPage('rail.minutesProvenance')}</p>

            {send}
        </RailCard>
    );
}
