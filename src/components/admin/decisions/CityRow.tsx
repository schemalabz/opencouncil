"use client";

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { CalendarX2, ChevronDown, ChevronRight, ExternalLink, Inbox, Loader2, Swords } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { NewTabMark } from '@/components/ui/new-tab-mark';
import { useToast } from '@/hooks/use-toast';
import { formatCalendarDate } from '@/lib/formatters/time';
import { RelativeTime } from '@/components/RelativeTime';
import type { CityDecisionHealth, CityState } from '@/lib/db/decisionHealth';
import type { CityDecisionDetail } from '@/lib/db/decisionHealthDetail';
import type { CandidateConflict } from '@/lib/db/decisionCandidates';
import { ConfirmSheet } from '@/components/meetings/decisions/ConfirmSheet';
import { diavgeiaDocUrl, diavgeiaSearchUrl } from '@/components/meetings/decisions/pdfUrl';
import { resolveCandidateConflict } from '@/lib/actions/decisions';
import { fetchCityDecisionDetail } from './actions';
import { buildMeetingGroups, documentCounts, orphanDocumentCount, type ListFilter } from './meetingGroups';
import { MeetingRows } from './MeetingRows';
import { coverageBands, MEETING_ROW_CAP, RECENT_SESSIONS } from '@/lib/db/decisionHealthDerive';
import { CoverageStrip } from './CoverageStrip';
import { narrowDetailToBody } from './bodyFilter';
import { BodyRows, type BodySelection } from './BodyRows';
import { QueueBadges } from './QueueBadges';
import { ROW_GRID } from './rowLayout';

const STATE_STYLE: Record<CityState, string> = {
    blocked: 'bg-red-50 text-red-700',
    needsTriage: 'bg-amber-50 text-amber-700',
    draining: 'bg-orange-50 text-[#fc550a]',
    drained: 'bg-green-50 text-green-700',
    notStarted: 'bg-muted text-muted-foreground',
    outOfScope: 'bg-muted text-muted-foreground',
};

interface SheetState {
    action: 'view' | 'reassign';
    title: string | null;
    decisionNumber: string | null;
    pdfUrl: string;
    ada: string | null;
    subjectName?: string | null;
    conflict?: CandidateConflict;
    /** The meeting the document belongs to, when known — the panel links to it. */
    meetingId?: string | null;
    /** The meeting of the subject holding the decision today, and its city: the holder can be in another city. */
    holderMeetingId?: string | null;
    holderCityId?: string | null;
}

/** A hero queue line asking this row to open on a specific filter. */
export interface OpenRequest {
    filter: ListFilter;
}

/** One city on the decisions overview; detail loads on first expansion. */
export function CityRow({ city, state, label, openRequest, refreshKey = 0 }: {
    city: CityDecisionHealth; state: CityState; label: string; openRequest?: OpenRequest | null;
    /** Changes when the page refreshes its numbers; the row then drops the detail it loaded before. */
    refreshKey?: number;
}) {
    const t = useTranslations('admin.decisionsOverview');
    const locale = useLocale();
    const router = useRouter();
    const { toast } = useToast();
    const [open, setOpen] = useState(false);
    const [detail, setDetail] = useState<CityDecisionDetail | null>(null);
    const [loading, setLoading] = useState(false);
    const [sheet, setSheet] = useState<SheetState | null>(null);
    const [filter, setFilter] = useState<ListFilter>('pending');
    const [selectedBody, setSelectedBody] = useState<BodySelection | null>(null);
    const [resolving, startResolve] = useTransition();

    const containerRef = useRef<HTMLDivElement>(null);
    const bands = coverageBands(city);

    // Loads can overlap: a refresh can start while the first load is in
    // flight, and their responses can arrive in either order. Only the newest
    // load writes; an older one, its result and its error are dropped.
    const latestLoad = useRef(0);
    const loadDetail = async (context: string, onError?: () => void) => {
        const load = ++latestLoad.current;
        try {
            const fresh = await fetchCityDecisionDetail(city.cityId);
            if (load === latestLoad.current) setDetail(fresh);
        } catch (e) {
            console.error(`fetchCityDecisionDetail failed ${context}`, e);
            if (load === latestLoad.current) onError?.();
        } finally {
            if (load === latestLoad.current) setLoading(false);
        }
    };

    const failOpen = () => {
        toast({ title: t('detailError'), variant: 'destructive' });
        setOpen(false);
    };

    const ensureDetail = async () => {
        if (detail || loading) return;
        setLoading(true);
        await loadDetail('on open', failOpen);
    };

    const toggle = async () => {
        const next = !open;
        setOpen(next);
        if (next) await ensureDetail();
        else setSelectedBody(null);
    };

    useEffect(() => {
        if (!openRequest) return;
        setOpen(true);
        setFilter(openRequest.filter);
        // The hero promised a city-wide queue; a body selection would hide it.
        setSelectedBody(null);
        containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        void ensureDetail();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the hero sends a new request
    }, [openRequest]);

    // The page refreshes its server counts when the reader comes back to the
    // tab (see DecisionsOverview). An open city fetches its rows again with
    // them; a closed one forgets the rows it loaded, and any load in flight,
    // and fetches when it opens. A close after the refresh does not cancel
    // it: the reopened city shows the fresh rows.
    const seenRefreshKey = useRef(refreshKey);
    useEffect(() => {
        if (seenRefreshKey.current === refreshKey) return;
        seenRefreshKey.current = refreshKey;
        // With no rows yet, this load replaced the first one: its failure is the open's failure.
        if (open) { void loadDetail('on return', detail ? undefined : failOpen); return; }
        latestLoad.current++;
        setDetail(null);
        setLoading(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the page refreshes
    }, [refreshKey]);

    const viewDoc = (doc: { title: string | null; decisionNumber: string | null; pdfUrl: string; ada: string }, meetingId?: string | null) =>
        setSheet({ action: 'view', title: doc.title, decisionNumber: doc.decisionNumber, pdfUrl: doc.pdfUrl, ada: doc.ada, meetingId });

    const resolveConflict = (conflict: CandidateConflict, resolution: 'reassign' | 'dismiss') => {
        startResolve(async () => {
            let outcome: Awaited<ReturnType<typeof resolveCandidateConflict>>;
            try {
                outcome = await resolveCandidateConflict(conflict.candidateId, resolution);
            } catch (e) {
                console.error('resolveCandidateConflict failed', e);
                toast({ title: t('conflict.failed'), variant: 'destructive' });
                return;
            }
            // The toast reports what actually happened — a reassign downgrades
            // to a rejection when the claiming subject got its own decision.
            toast({ title: t(`conflict.${outcome}`) });
            setSheet(null);
            // The resolution is committed; a refresh failure must not report it
            // as failed. router.refresh() re-renders the server counts too.
            await loadDetail('after resolve');
            router.refresh();
        });
    };

    return (
        <div ref={containerRef} className="scroll-mt-4 border-b border-border/60">
            {/* The row is the pointer target; the name button is the keyboard one, so the
                Diavgeia id can be a real link beside it. */}
            <div
                onClick={toggle}
                className={`grid w-full ${ROW_GRID} cursor-pointer items-center gap-2 px-1 py-2.5 text-left hover:bg-muted/40 sm:gap-3`}
            >
                {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                <span className="flex min-w-0 flex-col">
                    <button type="button" aria-expanded={open} onClick={e => { e.stopPropagation(); void toggle(); }}
                        className="truncate text-left text-sm font-semibold">
                        {label}
                    </button>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className={`w-fit rounded-[4px] px-1.5 py-px text-[10px] font-semibold ${STATE_STYLE[state]}`}>{t(`state.${state}`)}</span>
                        {city.diavgeiaUid && (
                            <a href={diavgeiaSearchUrl(city.diavgeiaUid)} target="_blank" rel="noopener noreferrer"
                                title={t('bodies.openInDiavgeia')} onClick={e => e.stopPropagation()}
                                className="font-mono text-[10px] text-muted-foreground hover:text-foreground hover:underline">
                                {t('row.diavgeia')} {city.diavgeiaUid}
                                <NewTabMark label={t('newTab')} />
                            </a>
                        )}
                    </span>
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                    {city.eligibleSubjects === 0 ? (
                        <span className="text-xs text-muted-foreground">{t('row.noMeetingsInRange')}</span>
                    ) : (
                        <>
                            <span className="text-sm tabular-nums">
                                <b>{city.linkedSubjects.toLocaleString(locale)}</b>
                                <span className="text-muted-foreground"> / {city.eligibleSubjects.toLocaleString(locale)} {t('row.withDecision')}</span>
                            </span>
                            <CoverageStrip coverage={city} />
                            {/* The work that is ours, as numbers: the bar shows the
                                proportion, and a thin band hides a count worth acting on. */}
                            {(bands.ourGap > 0 || bands.unread > 0) && (
                                <span className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground">
                                    {bands.ourGap > 0 && (
                                        <span className="text-amber-700">
                                            {t('row.ourGap', { count: bands.ourGap })}
                                        </span>
                                    )}
                                    {bands.unread > 0 && <span>{t('row.unread', { count: bands.unread })}</span>}
                                </span>
                            )}
                        </>
                    )}
                </span>
                {/* The record beside the present: an all-time ratio cannot show a
                    city that holds a healthy record and is failing now. */}
                <span className="hidden flex-col gap-1 sm:flex">
                    {city.recent.eligibleSubjects > 0 && (
                        <>
                            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                                {t('row.recent', { count: RECENT_SESSIONS })}
                            </span>
                            <CoverageStrip coverage={city.recent} />
                        </>
                    )}
                    {city.lastPollAt && (
                        <span className="text-[10px] text-muted-foreground">
                            {t('row.lastPoll')} <RelativeTime date={city.lastPollAt} />
                        </span>
                    )}
                </span>
                <span className="flex items-center justify-end gap-3 text-xs tabular-nums">
                    <QueueBadges queues={city} unplaceable={city.unplaceable.total} />
                </span>
            </div>

            {open && (
                <div className="px-5 pb-4 pt-1">
                    <BodyRows city={city} selected={selectedBody} onSelect={setSelectedBody} />
                    {loading && <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t('loadingDetail')}</div>}
                    {detail && (() => {
                        const shown = selectedBody === null ? detail : narrowDetailToBody(detail, selectedBody.bodyId);
                        const noSessionDocs = orphanDocumentCount(shown);
                        // Every chip counts decisions. This page is about decisions;
                        // a meeting is where they sit, not a thing to add to them.
                        // How many meetings hold them is said in words below. The
                        // counts sum the meeting rows, so a chip always equals
                        // the documents its rows hold.
                        const counts = documentCounts(shown.meetings);
                        const pendingCount = counts.conflicts + counts.unplaced + noSessionDocs;
                        const filters = [
                            { key: 'pending' as const, Icon: null, label: t('filters.pending'), count: pendingCount },
                            { key: 'conflicts' as const, Icon: Swords, label: t('filters.conflicts'), count: counts.conflicts },
                            { key: 'unplaced' as const, Icon: Inbox, label: t('filters.unplaced'), count: counts.unplaced },
                            { key: 'noSession' as const, Icon: CalendarX2, label: t('filters.noSession'), count: noSessionDocs },
                        ].filter(f => f.key === 'pending' || f.count > 0);
                        // The stored filter may point at a queue that emptied
                        // since; falling back beats an empty list with no chip.
                        const effective: ListFilter = filters.some(f => f.key === filter) ? filter : 'pending';
                        const groups = buildMeetingGroups(shown.meetings, effective);
                        // The cap trims the rendered rows only; every number above counts all of them.
                        const shownGroups = groups.slice(0, MEETING_ROW_CAP);
                        const showNoSession = effective === 'pending' || effective === 'noSession';
                        const bodyNameOf = (bodyId: string | null) => {
                            const row = city.bodies.find(b => (b.body?.id ?? null) === bodyId);
                            if (!row || row.body === null) return t('bodies.noBody');
                            return locale === 'el' ? row.body.name : row.body.name_en;
                        };
                        return (
                            <div>
                                {pendingCount === 0 && groups.length === 0 ? (
                                    <p className="py-1 text-sm text-muted-foreground">{t('sections.nothingWaiting')}</p>
                                ) : (
                                    <>
                                        <div className="flex flex-wrap gap-1.5">
                                            {filters.map(f => (
                                                <button key={f.key} type="button" onClick={() => setFilter(f.key)}
                                                    className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs tabular-nums ${effective === f.key
                                                        ? 'border-foreground bg-foreground font-semibold text-background'
                                                        : 'text-muted-foreground hover:text-foreground'}`}>
                                                    {f.Icon && <f.Icon className="h-3.5 w-3.5" aria-hidden />}{f.label} {f.count}
                                                </button>
                                            ))}
                                        </div>
                                        <p className="mt-1.5 text-[11px] text-muted-foreground">
                                            {/* The sentence states how many meetings hold this work,
                                                not how many rows fit below; the cap note says that. */}
                                            {t(`filters.${effective}Desc`, { meetings: groups.length })}
                                        </p>

                                        {groups.length > shownGroups.length && (
                                            <p className="mt-1 text-[11px] text-muted-foreground">
                                                {t('meetings.capped', { shown: shownGroups.length })}
                                            </p>
                                        )}

                                        {shownGroups.length > 0 && (
                                            <MeetingRows
                                                cityId={city.cityId}
                                                timezone={shown.timezone}
                                                groups={shownGroups}
                                                bodyNameOf={selectedBody === null ? bodyNameOf : undefined}
                                                onViewDoc={viewDoc}
                                                onConflict={({ document, holder, claim: cf }, meetingId) => cf ? setSheet({
                                                    action: 'reassign',
                                                    title: cf.existingDecision?.title ?? null,
                                                    decisionNumber: null,
                                                    pdfUrl: cf.existingDecision?.pdfUrl ?? diavgeiaDocUrl(cf.ada),
                                                    ada: cf.ada,
                                                    subjectName: cf.claimingSubject.name,
                                                    conflict: cf,
                                                    meetingId: cf.claimingSubject.councilMeetingId,
                                                    holderMeetingId: cf.existingDecision?.currentSubject.councilMeetingId,
                                                    holderCityId: cf.existingDecision?.currentSubject.cityId,
                                                }) : setSheet({
                                                    // Nothing here can resolve it; the sheet names the
                                                    // subject that holds the ΑΔΑ and links to its meeting.
                                                    action: 'view',
                                                    title: document.title,
                                                    decisionNumber: document.decisionNumber,
                                                    pdfUrl: document.pdfUrl,
                                                    ada: document.ada,
                                                    subjectName: holder.subjectName,
                                                    meetingId,
                                                    holderMeetingId: holder.councilMeetingId,
                                                    holderCityId: holder.cityId,
                                                })}
                                            />
                                        )}

                                        {/* Off the spine on purpose: a document that declares a
                                            session we do not hold belongs to no meeting and no
                                            body, so its only structure is the date it declares. */}
                                        {showNoSession && noSessionDocs > 0 && (
                                            <div className="mt-3 border-t border-border/60 pt-2">
                                                <h3 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                                    <CalendarX2 className="h-3.5 w-3.5" aria-hidden />
                                                    {t('noSession.title')} ({noSessionDocs.toLocaleString(locale)})
                                                </h3>
                                                <ul className="mt-1">
                                                    {shown.missingSessions.map(g => (
                                                        <li key={g.date} className="pb-1">
                                                            <div className="px-1 pt-1.5 text-[11px] text-muted-foreground">
                                                                {formatCalendarDate(g.date, locale)}
                                                                <span className="ml-1">({t(`missing.${g.kind}`)})</span>
                                                            </div>
                                                            <ul>
                                                                {g.documents.map(d => (
                                                                    <li key={d.ada}>
                                                                        <button type="button"
                                                                            className="flex w-full items-baseline gap-2 px-1 py-1 text-left text-xs hover:bg-muted/40"
                                                                            onClick={() => viewDoc(d)}>
                                                                            <CalendarX2 className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" aria-hidden />
                                                                            <span className="shrink-0 font-mono">{d.decisionNumber ?? d.ada}</span>
                                                                            <span className="min-w-0 truncate">{d.title ?? d.ada}</span>
                                                                        </button>
                                                                    </li>
                                                                ))}
                                                            </ul>
                                                        </li>
                                                    ))}
                                                </ul>
                                                <p className="mt-2 px-1 text-[11px] text-muted-foreground">{t('missing.hint')}</p>
                                            </div>
                                        )}
                                    </>
                                )}

                                {selectedBody !== null && city.unplaceable.total > 0 && (
                                    <p className="mt-1.5 text-[11px] text-muted-foreground">{t('bodies.orphansHidden')}</p>
                                )}
                            </div>
                        );
                    })()}
                </div>
            )}

            {sheet && (() => {
                const holderCityId = sheet.holderCityId ?? city.cityId;
                return (
                <ConfirmSheet
                    open
                    onOpenChange={o => { if (!o && !resolving) setSheet(null); }}
                    action={sheet.action}
                    decisionTitle={sheet.title}
                    decisionNumber={sheet.decisionNumber}
                    subjectName={sheet.subjectName ?? null}
                    holderName={sheet.conflict?.existingDecision?.currentSubject.name ?? null}
                    pdfUrl={sheet.pdfUrl}
                    ada={sheet.ada}
                    busy={resolving}
                    onConfirm={() => sheet.conflict && resolveConflict(sheet.conflict, 'reassign')}
                    onDismiss={sheet.action === 'reassign' && sheet.conflict ? () => resolveConflict(sheet.conflict!, 'dismiss') : undefined}
                    meetingLink={(sheet.meetingId || sheet.holderMeetingId) ? (
                        <>
                            {sheet.meetingId && (
                                <Link href={`/${city.cityId}/${sheet.meetingId}/decisions`}
                                    className="inline-flex items-center gap-1 text-xs text-[#fc550a] hover:underline">
                                    {t(sheet.action === 'reassign' ? 'conflict.claimantMeeting' : 'openMeeting')}
                                    <ExternalLink className="h-3 w-3" />
                                </Link>
                            )}
                            {sheet.holderMeetingId && (sheet.holderMeetingId !== sheet.meetingId || holderCityId !== city.cityId) && (
                                <Link href={`/${holderCityId}/${sheet.holderMeetingId}/decisions`}
                                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
                                    {t('conflict.holderMeeting')}
                                    <ExternalLink className="h-3 w-3" />
                                </Link>
                            )}
                        </>
                    ) : undefined}
                />
                );
            })()}
        </div>
    );
}
