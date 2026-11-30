"use client";

import { Fragment, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, ExternalLink, Loader2 } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import {
    ResponsiveSheet,
    ResponsiveSheetBody,
    ResponsiveSheetContent,
    ResponsiveSheetHeader,
    ResponsiveSheetTitle,
} from '@/components/ui/responsive-sheet';
import { AIGeneratedBadge } from '@/components/AIGeneratedBadge';
import { useCouncilMeetingData } from '@/components/meetings/CouncilMeetingDataContext';
import { useTranscriptOptions } from '@/components/meetings/options/OptionsContext';
import { useToast } from '@/hooks/use-toast';
import { captureEvent } from '@/lib/analytics/capture';
import { buildDecisionTable, type DecisionTableRow } from '@/lib/decisionsTable/rows';
import { surnameOf } from '@/lib/decisionsTable/namedVotes';
import { getActivePartyRole } from '@/lib/utils/roles';
import { downloadFromUrl } from '@/lib/export/download';
import { cn } from '@/lib/utils';
import type { ResultKey } from '@/lib/utils/decisionResult';
import { getWithdrawnLabel, sectionHeadingAt } from '@/lib/utils/subjects';
import { voteCountsPhrase } from '@/lib/utils/votes';
import { inlinePdfUrl } from '@/components/meetings/decisions/pdfUrl';

/**
 * The grid from `md` up, in the four columns of the Πίνακας the municipality
 * posts (issue 1029): α/α, the decision number, the subject, and one cell with
 * the result, the «Περίληψη» and the vote. The DOCX has the same columns in the
 * same order, so the page and the file are one table. Below `md` a row stacks:
 * the subject first, then the number, then the cell.
 *
 * The cells align on their first baseline: the title is a size larger than
 * the number and the result, and aligning the tops put its text a few pixels
 * below theirs.
 */
const ROW_GRID = 'md:grid md:grid-cols-[36px_110px_minmax(0,1fr)_minmax(0,1fr)] md:items-baseline md:gap-3';

/**
 * The Α/Α column exists from `md` up. Its label and its cells leave the a11y
 * tree together: a `role="table"` maps cells to labels by position, so a
 * hidden cell under a label that stayed shifts every label on the row.
 */
const INDEX_COLUMN = 'hidden md:block';

const RESULT_MUTED: ReadonlyArray<ResultKey> = ['withdrawn', 'noDecision', 'none', 'noVote'];

type Translate = ReturnType<typeof useTranslations>;

/**
 * The reader's Πίνακας αποφάσεων: the same rows as the admin decisions page,
 * read off the subjects the meeting page already holds, with no admin data.
 * A side panel on desktop and a drawer on a phone. The download is for admins:
 * the route checks again on the server.
 */
export function DecisionsTablePanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const { meeting, subjects, city, people } = useCouncilMeetingData();
    const { options } = useTranscriptOptions();
    const t = useTranslations('decisionsTable');
    const tSubject = useTranslations('Subject');
    const { toast } = useToast();
    const [exporting, setExporting] = useState(false);

    // The names of the members who did not vote FOR are for the people who edit
    // the city, as the vote of each member is on the subject page. A reader gets
    // the result and the counts.
    const namesVoters = options.editsAllowed;
    const table = useMemo(() => {
        const voters = new Map(people.map(person => {
            const party = getActivePartyRole(person.roles, undefined, meeting.dateTime)?.party ?? null;
            return [person.id, { name: person.name, surname: surnameOf(person.name_short, person.name), partyId: party?.id ?? null, partyName: party?.name ?? null }] as const;
        }));
        return buildDecisionTable(subjects.map(subject => ({
            ...subject,
            decision: subject.decision && { ...subject.decision, entered: subject.decision.enteredById !== null },
            votes: subject.votes.map(vote => ({ voteType: vote.voteType, personId: vote.person.id })),
            presence: subject.attendance.map(row => ({ personId: row.person.id, status: row.status })),
        })), namesVoters ? { voters, groupByParty: meeting.administrativeBody?.type === 'council' } : undefined);
    }, [subjects, people, meeting.dateTime, meeting.administrativeBody?.type, namesVoters]);
    const rowSubjects = table.rows.map(row => row.subject);
    const hasBothSections = table.rows.some(r => r.section === 'outOfAgenda') && table.rows.some(r => r.section === 'agenda');
    const hasSummary = table.rows.some(row => row.summary !== null);

    const handleExport = async () => {
        setExporting(true);
        try {
            await downloadFromUrl(
                `/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions/table`,
                `decisions-table-${city.id}-${meeting.id}.docx`,
            );
            captureEvent('meeting_page_action', { action: 'decisions_table_export', city_id: meeting.cityId, meeting_id: meeting.id });
            toast({ title: t('exportSuccess') });
        } catch {
            toast({ title: t('exportError'), variant: 'destructive' });
        } finally {
            setExporting(false);
        }
    };

    return (
        <ResponsiveSheet open={open} onOpenChange={onOpenChange}>
            <ResponsiveSheetContent className="sm:max-w-4xl" describedBy={null}>
                {/* The title says what the panel is; the meeting is the page behind it.
                    The download sits beside the title, where an admin looks first, and
                    leaves room on the right for the sheet's close control. */}
                <ResponsiveSheetHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 md:pr-10">
                    <ResponsiveSheetTitle>{t('title')}</ResponsiveSheetTitle>
                    {options.editsAllowed && (
                        <Button variant="outline" size="sm" onClick={handleExport} disabled={exporting}>
                            {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                            {t('export')}
                        </Button>
                    )}
                </ResponsiveSheetHeader>
                <ResponsiveSheetBody>
                    {table.rows.length === 0 ? (
                        <p className="py-6 text-sm text-muted-foreground">{t('empty')}</p>
                    ) : (
                        <div role="table" aria-label={t('title')}>
                            <div role="row" className={cn(ROW_GRID, 'sr-only border-b border-foreground/10 text-[11px] font-medium text-muted-foreground md:not-sr-only md:py-2')}>
                                <div role="columnheader" className={INDEX_COLUMN}>{t('docx.colIndex')}</div>
                                <div role="columnheader">{t('docx.colNumber')}</div>
                                <div role="columnheader">{t('docx.colSubject')}</div>
                                <div role="columnheader">{t('docx.colCell')}</div>
                            </div>
                            {table.rows.map((row, i) => {
                                const heading = hasBothSections ? sectionHeadingAt(rowSubjects, i) : null;
                                return (
                                    <Fragment key={row.subject.id}>
                                        {heading && (
                                            <div role="presentation" className="-mt-px border-t border-border/60 pb-1 pt-3 text-[12px] font-semibold text-muted-foreground">
                                                {t(heading === 'agenda' ? 'sectionAgenda' : 'sectionOutOfAgenda')}
                                            </div>
                                        )}
                                        <Row row={row} t={t} tSubject={tSubject} cityId={city.id} meetingId={meeting.id} />
                                    </Fragment>
                                );
                            })}
                            {table.beforeAgenda.length > 0 && (
                                <div role="row" className="py-3 text-[13px] text-muted-foreground">
                                    <div role="cell">{t('beforeAgenda', { n: table.beforeAgenda.length })}</div>
                                </div>
                            )}
                        </div>
                    )}
                    {hasSummary && <AIGeneratedBadge className="mt-3 justify-end" />}
                </ResponsiveSheetBody>
            </ResponsiveSheetContent>
        </ResponsiveSheet>
    );
}

function Row({ row, t, tSubject, cityId, meetingId }: { row: DecisionTableRow; t: Translate; tSubject: Translate; cityId: string; meetingId: string }) {
    const muted = RESULT_MUTED.includes(row.result);
    const index = row.subject.agendaItemIndex;
    return (
        <div role="row" className={cn(ROW_GRID, 'flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-foreground/5 py-3')}>
            <div role="cell" className={cn(INDEX_COLUMN, 'text-[13px] tabular-nums text-muted-foreground')}>{index ?? ''}</div>
            <div role="cell" className="order-2 text-[13px] md:order-none">
                {row.subject.withdrawn || row.subject.noDecision ? (
                    <span className="text-muted-foreground">—</span>
                ) : row.decision && !row.decision.pdfUrl ? (
                    // The office's entry, before its document is published: the number, with nothing to open.
                    <span className="font-medium tabular-nums">{row.decision.number ?? '—'}</span>
                ) : row.decision?.pdfUrl ? (
                    <a
                        href={inlinePdfUrl(row.decision.pdfUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={t('openDocument')}
                        className="inline-flex items-center gap-1 font-medium tabular-nums hover:text-primary hover:underline"
                    >
                        {row.decision.number ?? t('linked')}
                        <ExternalLink className="h-3 w-3" />
                    </a>
                ) : (
                    <span className="rounded-full border border-dashed border-amber-400 px-2 py-px text-[11px] font-medium text-amber-700">{t('pending')}</span>
                )}
            </div>
            <div role="cell" className="order-1 w-full min-w-0 text-[14px] md:order-none md:w-auto">
                <Link
                    href={`/${cityId}/${meetingId}/subjects/${row.subject.id}`}
                    className={cn('hover:text-primary hover:underline', row.subject.withdrawn && 'text-muted-foreground')}
                >
                    {index !== null && <span className="mr-1 text-muted-foreground md:hidden">{index}.</span>}
                    {row.subject.name}
                </Link>
            </div>
            <div role="cell" className="order-3 w-full min-w-0 space-y-1 text-[13px] md:order-none md:w-auto">
                <div>
                    {row.result === 'withdrawn' ? (
                        <span className="text-muted-foreground">{getWithdrawnLabel(tSubject, row.subject)}</span>
                    ) : (
                        <span
                            className={cn(muted ? 'text-muted-foreground' : 'font-medium text-foreground', row.result === 'noVote' && 'cursor-help border-b border-dotted border-muted-foreground/50')}
                            title={row.result === 'noVote' ? t('noVoteHint') : undefined}
                        >
                            {t(`docx.result.${row.result}`)}
                        </span>
                    )}
                    {/* The counts stand in for the names where the table names nobody. */}
                    {row.voteCounts && row.named.length === 0 && (
                        <span className="text-[12px] text-muted-foreground"> · {voteCountsPhrase(t, row.voteCounts)}</span>
                    )}
                </div>
                {row.summary && (
                    <p className="text-[12.5px] leading-snug text-muted-foreground">
                        {row.summary.text}
                        {row.summary.source === 'discussion' && (
                            <span className="ml-1.5 whitespace-nowrap text-[11px] uppercase tracking-wide text-muted-foreground/70">· {t('fromDiscussion')}</span>
                        )}
                    </p>
                )}
                {row.named.map(group => (
                    <div key={group.vote} className="text-[12.5px] leading-snug">
                        <div className="font-medium">{t(`docx.named.${group.vote}`, { count: group.entries.reduce((n, e) => n + (e.kind === 'party' ? e.surnames.length : 1), 0) })}</div>
                        <ul className="list-disc pl-4 text-muted-foreground">
                            {group.entries.map((entry, i) => (
                                <li key={i}>
                                    {entry.kind === 'party'
                                        ? t('docx.party', { party: entry.partyName, surnames: entry.surnames.join(', '), count: entry.surnames.length })
                                        : entry.partyName ? `${entry.name} (${entry.partyName})` : entry.name}
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            </div>
        </div>
    );
}
