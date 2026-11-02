"use client";

import { useLocale, useTranslations } from 'next-intl';
import { Inbox, Swords } from 'lucide-react';
import { realmPageUrl } from '@/lib/utils/realmPageUrl';
import { NewTabMark } from '@/components/ui/new-tab-mark';
import { formatCalendarDate } from '@/lib/formatters/time';
import { meetingDisplayName, meetingLabel, type MeetingNameFields } from '@/lib/meetingName';
import type { CityMeetingRow, MeetingConflictDocument, MeetingDocument } from '@/lib/db/decisionHealthDetail';
import type { MeetingGroup } from './meetingGroups';
import { CoverageStrip, SurplusMark } from './CoverageStrip';
import { QueueBadges } from './QueueBadges';

/**
 * The worklist of one city, one row per meeting. The meeting is the unit
 * because it is what a reader opens and acts on: it carries a coverage number,
 * it carries the documents waiting to be placed, and it is one page.
 *
 * The coverage number and the queue badges are different denominators — the
 * first counts subjects, the second counts documents — so they sit in separate
 * columns and never sum. A meeting can hold every subject linked and still
 * carry loose documents.
 */
export function MeetingRows({ cityId, siteUrl, timezone, groups, bodyOf, onViewDoc, onConflict }: {
    cityId: string;
    /** The base URL of the city's realm: the meeting pages are on that host, not on the admin host. */
    siteUrl: string;
    /** The city's timezone, which the derived meeting titles read. */
    timezone: string;
    groups: MeetingGroup[];
    /**
     * The body of a row's meeting, so the row can name it, or null when the
     * city's list does not hold it. Left out when the list is already
     * narrowed to one body.
     */
    bodyOf?: (bodyId: string | null) => MeetingBody | null;
    onViewDoc: (doc: MeetingDocument, meetingId: string) => void;
    onConflict: (conflict: MeetingConflictDocument, meetingId: string) => void;
}) {
    return (
        <ul className="mt-2">
            {groups.map(g => (
                <li key={g.meeting.id} className="border-b border-border/60 py-1.5">
                    <MeetingHeader cityId={cityId} siteUrl={siteUrl} timezone={timezone} meeting={g.meeting} bodyOf={bodyOf} />
                    {g.rows.length > 0 && (
                        <ul className="mt-1">
                            {g.rows.map(r => r.kind === 'conflict' ? (
                                <li key={`c-${r.conflict.document.id}`}>
                                    <ConflictRow conflict={r.conflict} onClick={() => onConflict(r.conflict, g.meeting.id)} />
                                </li>
                            ) : (
                                <li key={`u-${r.document.id}`}>
                                    <UnplacedRow u={r.document} onClick={() => onViewDoc(r.document, g.meeting.id)} />
                                </li>
                            ))}
                        </ul>
                    )}
                    <MeetingFooter hiddenRows={g.hiddenRows} />
                </li>
            ))}
        </ul>
    );
}

type MeetingBody = NonNullable<MeetingNameFields['administrativeBody']>;

const UNMEASURED_LABEL = { tooFresh: 'meetings.tooFresh', notCounted: 'meetings.notCounted', noSubjects: 'meetings.noSubjects' } as const;

function MeetingHeader({ cityId, siteUrl, timezone, meeting, bodyOf }: {
    cityId: string; siteUrl: string; timezone: string; meeting: CityMeetingRow;
    bodyOf?: (bodyId: string | null) => MeetingBody | null;
}) {
    const t = useTranslations('admin.decisionsOverview');
    const locale = useLocale();
    const c = meeting.coverage;
    const body = bodyOf ? bodyOf(meeting.administrativeBodyId) : null;
    // The date column prints the date, so the label leaves it out.
    const name = bodyOf
        ? meetingLabel({ ...meeting, administrativeBody: body }, locale, timezone, { date: false })
        : meetingDisplayName(meeting, locale, timezone);

    return (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1">
            {/* The heading is the link: the meeting page is where the work happens. */}
            <a href={realmPageUrl(siteUrl, locale, `/${cityId}/${meeting.id}/decisions`)} target="_blank" rel="noopener noreferrer"
                title={t('openMeeting')}
                className="group flex min-w-0 flex-1 items-baseline gap-x-3 hover:underline">
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {formatCalendarDate(meeting.sessionDate, locale)}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    {bodyOf && body === null && <span className="mr-1.5 font-normal text-muted-foreground">{t('bodies.noBody')} ·</span>}
                    {name}
                    <NewTabMark label={t('newTab')}
                        className="ml-1 h-3 w-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                </span>
            </a>

            {typeof c === 'string' ? (
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    {t(UNMEASURED_LABEL[c])}
                    <SurplusMark surplus={meeting.surplus} />
                </span>
            ) : (
                <span className="flex w-28 shrink-0 flex-col gap-1">
                    <span className="text-[11px] tabular-nums">
                        <b>{c.linkedSubjects.toLocaleString(locale)}</b>
                        <span className="text-muted-foreground"> / {c.eligibleSubjects.toLocaleString(locale)}</span>
                    </span>
                    <CoverageStrip coverage={c} surplus={meeting.surplus} />
                </span>
            )}

            <span className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums">
                <QueueBadges empty={null} queues={{
                    failedMeetings: meeting.pollFailed ? 1 : 0,
                    conflicts: meeting.conflicts,
                    unplacedCandidates: meeting.unplaced,
                }} />
            </span>
        </div>
    );
}

/** How many documents the row could not fit. */
function MeetingFooter({ hiddenRows }: { hiddenRows: number }) {
    const t = useTranslations('admin.decisionsOverview');
    if (hiddenRows === 0) return null;
    return (
        <div className="mt-1 px-1 text-[11px] text-muted-foreground">
            {t('meetings.more', { count: hiddenRows })}
        </div>
    );
}

/**
 * A claim the overview can resolve names the subject that claims the ΑΔΑ. A
 * document without one is view-only here, and names the subject that holds it;
 * the meeting's own page resolves it.
 */
function ConflictRow({ conflict, onClick }: { conflict: MeetingConflictDocument; onClick: () => void }) {
    const t = useTranslations('admin.decisionsOverview');
    const { document, holder, claim } = conflict;
    return (
        <button type="button" onClick={onClick}
            className="flex w-full items-baseline gap-2 bg-amber-50/40 px-1 py-1 text-left text-xs hover:bg-amber-50">
            <Swords className="h-3.5 w-3.5 shrink-0 self-center text-amber-700" aria-hidden />
            <span className="shrink-0 font-mono">{document.ada}</span>
            <span className="min-w-0 flex-1 truncate">{claim?.existingDecision?.title ?? document.title}</span>
            <span className="shrink-0 text-amber-700">
                {claim
                    ? t('conflict.claims', { subject: claim.claimingSubject.name })
                    : t('conflict.heldBy', { subject: holder.subjectName })}
            </span>
        </button>
    );
}

function UnplacedRow({ u, onClick }: { u: MeetingDocument; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick}
            className="flex w-full items-baseline gap-2 px-1 py-1 text-left text-xs hover:bg-muted/40">
            <Inbox className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" aria-hidden />
            <span className="shrink-0 font-mono">{u.decisionNumber ?? u.ada}</span>
            <span className="min-w-0 truncate">{u.title ?? u.ada}</span>
        </button>
    );
}
