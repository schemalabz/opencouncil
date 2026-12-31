"use client";

import { Loader2, RotateCcw, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AdminOnly, AdminToolButton } from '@/components/admin/AdminStrip';
import { Switch } from '@/components/ui/switch';
import { RailCard } from '@/components/ui/rail-card';
import { PresenceCard } from '@/components/meetings/decisions/rail/PresenceCard';
import { AttendanceChangesCard } from '@/components/meetings/decisions/rail/AttendanceChangesCard';
import { DiscussionOrderCard } from '@/components/meetings/decisions/rail/DiscussionOrderCard';
import { MinutesCard } from '@/components/meetings/decisions/rail/MinutesCard';
import { DecisionsTableCard } from '@/components/meetings/decisions/rail/DecisionsTableCard';
import { minutesReadiness, type Timeline } from '@/components/meetings/decisions/timeline';
import type { MinutesData, MissingValue } from '@/lib/minutes/types';
import type { AuthorityType } from '@prisma/client';
import { IssuesCard } from '@/components/meetings/decisions/rail/IssuesCard';
import { ConventionsSection, type ConventionsPanel } from '@/components/meetings/decisions/rail/ConventionsSection';
import type { Issue } from '@/lib/derivation/types';

/**
 * The decisions page's rail: the two export cards, the meeting's facts
 * (presence, attendance changes, discussion order), the body's reading rules,
 * and — for a city admin only — the staff block. No fetching: the page owns
 * every value and callback, this only composes the cards.
 *
 * The export cards are a `minutes.export` holder's, and the rules a
 * `records.edit` holder's: the rules link to the body form that right opens.
 * A viewer gets the facts alone.
 *
 * The minutes card leads because it is the only card here that does anything,
 * and because producing the πρακτικά is often why a city admin opened the
 * page. On a phone the rail stacks below the whole table, so last place put
 * the export at the bottom of a very long page.
 *
 * The staff block holds the audit-mode switch and the two controls nobody
 * else may run: a poll that bypasses the task server's extraction cache, and
 * the destructive extraction reset. The ordinary Diavgeia re-check belongs to every admin and
 * lives on the questions card, so it is not repeated here. Where the decisions
 * come from is on the page's status line, where a city admin can read it too.
 *
 * Each of the three sits on its own solid surface inside the one frame: the
 * stripes mark the block, and text you have to read is not printed on them.
 */
export function DecisionsRail({
    minutes,
    missingMinutesValues,
    timeline,
    cityAdmin,
    canEdit,
    canExport,
    auditMode,
    onAuditModeChange,
    conventions,
    readsDecisions,
    toRead,
    isSuperAdmin,
    minutesAvailable,
    onPreviewMinutes,
    onExportDocx,
    onExportDecisionsTable,
    previewDisabled,
    isPolling,
    onPollSkippingCache,
    isClearing,
    onResetExtractions,
    showResetExtractions,
    issues,
    subjectName,
    personName,
    subjectOrder,
    openIssueSubjectId,
    onSelectIssueSubject,
    onRederive,
    isRederiving,
    onExplainDerivation,
    minutesSend,
    authorityType,
    entry,
}: {
    /** Null while the minutes have not loaded (or failed to): the presence,
     * attendance-changes and discussion-order cards render nothing then. */
    minutes: MinutesData | null;
    /** The values that the fixed sentences of the minutes of this body print without. */
    missingMinutesValues?: MissingValue[];
    timeline: Timeline | null;
    cityAdmin: boolean;
    /** The `records.edit` right: the reading rules and their form. */
    canEdit: boolean;
    /** The `minutes.export` right: the minutes and decisions-table cards. */
    canExport: boolean;
    auditMode: boolean;
    onAuditModeChange: (value: boolean) => void;
    /** The reading rules the derivation applied, and the body they belong to.
     * Null when the meeting names no administrative body: there is then no body
     * to describe and no form to send anyone to. */
    conventions: ConventionsPanel | null;
    /** A poll reads this body's decisions: it has recorded reading rules. */
    readsDecisions: boolean;
    /** Decisions that a person linked and no poll read yet: the questions card asks for their reading. */
    toRead: number;
    /** The minutes card tells a superadmin that a decision was not read, and everyone else that we work on it. */
    isSuperAdmin: boolean;
    /** False for an authority that gets no minutes (authorityHasDocument). */
    minutesAvailable: boolean;
    /** The cards name the authority and its head: a municipality or a region. */
    authorityType: AuthorityType;
    onPreviewMinutes: () => void;
    onExportDocx: () => void;
    /** Downloads the Πίνακας αποφάσεων the municipality posts, as a DOCX. */
    onExportDecisionsTable: () => void;
    previewDisabled: boolean;
    isPolling: boolean;
    /** Polls Diavgeia and re-extracts every document, cache or no cache.
     * Null when the meeting takes no decisions: the button is disabled, and
     * the footer says why. */
    onPollSkippingCache: (() => void) | null;
    isClearing: boolean;
    onResetExtractions: () => void;
    /** Whether the meeting has any extracted data left to reset. */
    showResetExtractions: boolean;
    /** What the derivation could not settle. Empty until it loads. */
    issues: Issue[];
    subjectName: (subjectId: string) => string | undefined;
    /** Names the person an issue is about; undefined for an id the page does not hold. */
    personName: (personId: string) => string | undefined;
    /** The table's order of subjects, which the issues card walks. */
    subjectOrder: string[];
    /** The subject whose issues are open in the table. */
    openIssueSubjectId: string | null;
    /** Opens a subject's issues in the table, from the issues card. */
    onSelectIssueSubject: (subjectId: string) => void;
    onRederive: () => void;
    isRederiving: boolean;
    /** Opens the page's derivation glossary from the issues card. Superadmin-only,
     * so the page passes it to one and withholds it from everyone else. */
    onExplainDerivation?: () => void;
    /** The minutes card's line about the send to the back office, when the body sends its minutes. */
    minutesSend?: React.ReactNode;
    /**
     * The office's entry of its Draft Minutes (issue 1029): a field on the Πίνακας
     * card, the control that opens the attendance entry, and the card of the
     * out-of-agenda items. The control is null when the attendance came from a
     * decision document. The card is null while the guide shows and after a summarize.
     */
    entry?: { tableCard: React.ReactNode; attendanceAction: React.ReactNode | null; outOfAgendaCard?: React.ReactNode | null } | null;
}) {
    const tPage = useTranslations('admin.decisionsPage');
    const tCommon = useTranslations('Common');
    const changes = timeline?.items.filter((item): item is Extract<typeof item, { type: 'presence' }> => item.type === 'presence') ?? [];

    return (
        <div className="flex min-w-0 flex-col gap-3.5">
            {canExport && (
                <MinutesCard
                    available={minutesAvailable}
                    onPreview={onPreviewMinutes}
                    onExport={onExportDocx}
                    previewDisabled={previewDisabled}
                    readiness={minutes && minutesReadiness(minutes)}
                    readsDecisions={readsDecisions}
                    toRead={toRead}
                    isSuperAdmin={isSuperAdmin}
                    missingValues={missingMinutesValues}
                    onRederive={onRederive}
                    isRederiving={isRederiving}
                    showRederive={cityAdmin && auditMode}
                    send={minutesSend}
                />
            )}
            {canExport && <DecisionsTableCard onExport={onExportDecisionsTable} authorityType={authorityType}>{entry?.tableCard}</DecisionsTableCard>}
            {minutes && timeline?.rollCall
                ? <PresenceCard rollCall={timeline.rollCall} authorityType={authorityType} action={entry?.attendanceAction} />
                : entry?.attendanceAction && (
                    <RailCard title={tPage('attendance')}>
                        <div className="space-y-1.5 text-xs">
                            <p className="text-muted-foreground">{tPage('entry.attendanceEmpty')}</p>
                            <div>{entry.attendanceAction}</div>
                        </div>
                    </RailCard>
                )}
            {entry?.outOfAgendaCard}
            {minutes && (
                <AttendanceChangesCard changes={changes} subjects={minutes.subjects} attendanceChanges={minutes.attendanceChanges} />
            )}
            {minutes && <DiscussionOrderCard data={minutes} />}
            {canEdit && conventions && <ConventionsSection panel={conventions} />}
            {cityAdmin && (
                // One frame, not two: the block wore the AdminOnly stripes and
                // then striped each control row inside them again, so the
                // hazard pattern read as two nested warnings about one thing.
                <AdminOnly label={tCommon('adminOnly')}>
                    <div className="space-y-3 px-1 pb-1">
                        {/* The issues read against audit mode below, which only a
                            superadmin has, so they sit in the same frame. */}
                        <IssuesCard
                            issues={issues}
                            subjectName={subjectName}
                            personName={personName}
                            subjectOrder={subjectOrder}
                            openSubjectId={openIssueSubjectId}
                            onSelectSubject={onSelectIssueSubject}
                            onExplainDerivation={onExplainDerivation}
                        />
                        <div className="rounded-lg border bg-background p-2.5">
                            <label className="flex items-center justify-between gap-3">
                                <span className="text-xs font-medium">{tPage('auditMode')}</span>
                                <Switch checked={auditMode} onCheckedChange={onAuditModeChange} />
                            </label>
                            <p className="mt-1 text-[11px] text-muted-foreground">{tPage('auditModeHint')}</p>
                        </div>
                        {/* The controls' own surface. Their 11px hints used to be
                            printed straight onto the stripes, where the pattern
                            runs through every letter of the text you have to read
                            before pressing a destructive button. */}
                        <div className="space-y-3 rounded-lg border bg-background p-2.5">
                            <div className="space-y-1.5">
                                <AdminToolButton disabled={isPolling || !onPollSkippingCache} onClick={onPollSkippingCache ?? undefined}>
                                    <Search className="h-3.5 w-3.5 mr-1.5" />
                                    {tPage('pollButtonSkipCache')}
                                </AdminToolButton>
                                <p className="text-[11px] text-muted-foreground">{tPage('skipCacheHint')}</p>
                            </div>
                            {showResetExtractions && (
                                <div className="space-y-1.5">
                                    <AdminToolButton destructive disabled={isClearing} onClick={onResetExtractions}>
                                        {isClearing ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5 mr-1.5" />}
                                        {tPage('resetExtractions')}
                                    </AdminToolButton>
                                    <p className="text-[11px] text-muted-foreground">{tPage('resetExtractionsDescription')}</p>
                                </div>
                            )}
                        </div>
                    </div>
                </AdminOnly>
            )}
        </div>
    );
}
