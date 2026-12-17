import { ChevronRight } from 'lucide-react';
import { TrackedLink } from '@/components/analytics/TrackedLink';
import { useLocale, useTranslations } from 'next-intl';
import { AdminBodyLabel } from '@/components/cities/overview/AdminBodyLabel';
import { MeetingStageChip } from '@/components/meetings/stage/MeetingStageChip';
import { stageChipDetail } from '@/components/meetings/stage/stageDetail';
import type { CouncilMeetingWithSubjectPreview } from '@/lib/db/meetings';
import { SUBJECT_PREVIEW_COUNT } from '@/lib/utils/subjects';
import { formatDateStamp, formatDateTime } from '@/lib/formatters/time';
import { stageSignalsFromPreview } from '@/lib/meetingStage';
import { presentationKey, publicMeetingPresentation } from '@/lib/meetingPresentation';
import { TopicIcon } from '@/components/TopicIcon';
import { localizeText } from '@/lib/serbian';
import { getMeetingMediaType, sortSubjectsByImportance } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { surfaceCardClass } from '@/components/ui/surface-card';
import { AdminOnly } from '@/components/admin/AdminStrip';
import { meetingDisplayName } from '@/lib/meetingName';

interface MeetingCardV2Props {
    /**
     * The preview projection, not the full meeting: the card draws three titles
     * and a count, and the full one carries every subject's prose to do it.
     */
    item: CouncilMeetingWithSubjectPreview;
    editable: boolean;
    cityTimezone: string;
    /**
     * The instant the stage is judged against, fixed by the server page.
     *
     * These cards render inside `List`, a client component, so they run once on
     * the server and again on hydration. Reading `new Date()` in both gave two
     * clocks: a meeting starting at 12:00 rendered `upcoming` at 11:59:59 and
     * `live` a moment later, and only the detail line carried
     * `suppressHydrationWarning` — the stage word and its tone did not.
     */
    now: Date;
}

/**
 * A meeting in a list.
 *
 * Anchored on a date stamp rather than on its title, because a council's meeting
 * names are near-identical ("Δημοτικό Συμβούλιο 11/02/26") and the date is what
 * distinguishes one card from the next. The administrative body sits beside it,
 * since council and committee decide different things.
 *
 * Under the title, the facts line: when, and — until the meeting is complete —
 * the stage it is in (lib/meetingStage.ts). Below, the three most-discussed
 * items — what the meeting was actually about, which the title never says —
 * and how many there are in all.
 *
 * Deliberately hook-light so it renders in both a Server Component (the city
 * overview) and inside List, which is a client component.
 */
export default function MeetingCardV2({ item: meeting, cityTimezone, now }: MeetingCardV2Props) {
    const t = useTranslations('MeetingCard');
    const tMeeting = useTranslations('CouncilMeeting');
    const tCommon = useTranslations('Common');
    const tStage = useTranslations('meetingStage');
    const locale = useLocale();

    const date = meeting.dateTime instanceof Date ? meeting.dateTime : new Date(meeting.dateTime);
    const { day, monthYear } = formatDateStamp(date, cityTimezone, locale);
    const stage = presentationKey(publicMeetingPresentation(meeting, stageSignalsFromPreview(meeting), now));
    const media = getMeetingMediaType(meeting);
    const upcoming = stage === 'upcoming';
    const subjects = sortSubjectsByImportance(meeting.subjects, 'importance');
    const subjectCount = meeting.subjects.length;

    const card = (
        <TrackedLink
            href={`/${meeting.cityId}/${meeting.id}`}
            prefetch={false}
            event="meeting_opened"
            eventProps={{
                surface: 'meeting_card',
                city_id: meeting.cityId,
                meeting_id: meeting.id,
                upcoming,
                stage,
                subject_count: subjectCount,
            }}
            className={cn(
                surfaceCardClass,
                'group flex h-full flex-col overflow-hidden transition-shadow hover:shadow-md hover:no-underline',
                upcoming && 'border-orange/50',
            )}
        >
            <div
                className={cn(
                    'flex items-center justify-between gap-2 border-b px-4 py-3',
                    upcoming ? 'border-orange/25 bg-orange/[0.07]' : 'border-border bg-muted/40',
                )}
            >
                <span className="flex items-baseline gap-2 tabular-nums">
                    <span className={cn('text-2xl leading-none tracking-tight', upcoming && 'text-orange')}>
                        {day}
                    </span>
                    <span className="text-[10px] font-extrabold tracking-[0.14em] text-muted-foreground">{monthYear}</span>
                </span>

                <span className="flex min-w-0 items-center gap-2">
                    {!meeting.released && (
                        <span className="shrink-0 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive">
                            {t('notPublic')}
                        </span>
                    )}
                    <AdminBodyLabel
                        body={meeting.administrativeBody}
                        locale={locale}
                        className="min-w-0 shrink text-[11px]"
                    />
                </span>
            </div>

            <div className="flex flex-1 flex-col p-4">
                <h3 className="text-left! text-lg leading-snug transition-colors group-hover:text-orange">
                    {meetingDisplayName(meeting, locale, cityTimezone)}
                </h3>
                {/* Gaps, not dots, between the facts — the ring is its own separator, as an icon would be. */}
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                    <span>{formatDateTime(date, cityTimezone, 'medium', locale)}</span>
                    {media && <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{t(media)}</span>}
                    {stage !== 'complete' && (
                        <MeetingStageChip
                            stage={stage}
                            size="sm"
                            detail={stageChipDetail(tStage, stage, date, cityTimezone, locale, now)}
                        />
                    )}
                </p>

                {subjects.length > 0 ? (
                    <>
                        <ul className="mt-3 flex flex-col gap-1.5 border-t border-border py-3">
                            {subjects.slice(0, SUBJECT_PREVIEW_COUNT).map(subject => (
                                <li key={subject.id} className="flex items-center gap-2.5 text-[13px] leading-snug">
                                    <TopicIcon
                                        color={subject.topic?.colorHex}
                                        icon={subject.topic?.icon}
                                        size="sm"
                                    />
                                    <span className="min-w-0 truncate text-foreground/85">
                                        {localizeText(subject.name, locale)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        <span className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                            {tMeeting('subjectsCount', { count: subjectCount })}
                            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        </span>
                    </>
                ) : (
                    <span className="mt-3 flex items-center gap-3 border-t border-border pt-3 text-xs text-muted-foreground">
                        <span className="h-px flex-1 bg-border" aria-hidden />
                        {t('noSubjects')}
                        <span className="h-px flex-1 bg-border" aria-hidden />
                    </span>
                )}
            </div>
        </TrackedLink>
    );

    // An unreleased meeting reaches no one but staff — the public queries filter
    // it out — so the card says whose it is. `h-full` on the frame keeps the
    // card the height the grid row gave it.
    return meeting.released ? card : (
        <AdminOnly label={tCommon('adminOnly')} className="h-full">{card}</AdminOnly>
    );
}
