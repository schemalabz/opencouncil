import { useTranslations } from 'next-intl';
import type { HotSubjectCard } from '@/lib/hotSubjectCards';
import { formatDate } from '@/lib/formatters/time';
import { localizeText } from '@/lib/serbian';
import { FactDot } from '@/components/ui/fact-dot';
import { TopicIcon } from '@/components/TopicIcon';
import { SubjectImage } from '@/components/subject/SubjectImage';
import { cn } from '@/lib/utils';
import { AdminBodyLabel } from './AdminBodyLabel';

interface HotTopicRowProps {
    card: HotSubjectCard;
    /** Position in the ranking, 1-based. */
    rank: number;
    timezone: string;
    locale: string;
    /** Opens this row in place. */
    onOpen: () => void;
}

/** An entry's place in the ranking, padded so single digits hold the column. */
export function HotTopicRank({ rank, className }: { rank: number; className?: string }) {
    return (
        <span className={cn('w-6 shrink-0 text-xs font-bold tabular-nums text-muted-foreground', className)}>
            {String(rank).padStart(2, '0')}
        </span>
    );
}

/** `sm` for a row under the leader, `md` for the leader itself. */
const FACTS_SIZES = {
    sm: { line: 'mt-1 gap-x-2 gap-y-0.5 text-[11px]', body: 'text-[11px]' },
    md: { line: 'mt-2 gap-x-2.5 gap-y-1 text-xs', body: undefined },
} as const;

/** The facts' ink: the card's own on a row, white on the leader's dark scrim. */
const FACTS_TONES = {
    plain: { line: 'text-muted-foreground', strong: 'text-foreground', body: undefined },
    inverted: { line: 'text-white/75', strong: 'text-white', body: 'text-white/75' },
} as const;

/**
 * Which body took the subject up, when, and how many people spoke — the line
 * every hot-topic entry carries under its title.
 *
 * The debate time keeps its own column where there is width for one. On a phone
 * that column took two thirds of the title, so it joins the facts here instead —
 * still the loudest of them, since it is what the list is ranked on.
 */
export function HotTopicFacts({ card, timezone, locale, size, inverted = false }: {
    card: HotSubjectCard;
    timezone: string;
    locale: string;
    size: keyof typeof FACTS_SIZES;
    /** On the leader's dark scrim, where the card's ink would vanish. */
    inverted?: boolean;
}) {
    const t = useTranslations('cityOverview');
    const { meeting, stats } = card;
    const sizing = FACTS_SIZES[size];
    const tone = FACTS_TONES[inverted ? 'inverted' : 'plain'];

    // A span rather than a div: a row mounts this inside its <button>.
    return (
        <span className={cn('flex flex-wrap items-center', sizing.line, tone.line)}>
            <span className={cn('font-bold sm:hidden', tone.strong)}>
                {t('discussionMinutes', { minutes: stats.minutes })}
            </span>
            <FactDot className="sm:hidden" />
            <AdminBodyLabel body={meeting.administrativeBody} locale={locale} className={cn(sizing.body, tone.body)} />
            <FactDot />
            <span>{formatDate(meeting.dateTime, timezone, locale)}</span>
            <FactDot />
            <span>{t('speakerCount', { count: stats.speakerCount })}</span>
        </span>
    );
}

/**
 * One subject below the leader.
 *
 * The subject's illustration is a small picture at the start of the row, with the
 * topic on its corner, and the text is on the plain card. The debate time, which
 * the list is ranked on, is the figure at the row's end.
 *
 * No avatars here — they would put a handful of full person records per row into
 * the payload for a list that is read as a ranking, not as a set of profiles.
 */
export function HotTopicRow({ card, rank, timezone, locale, onOpen }: HotTopicRowProps) {
    const t = useTranslations('cityOverview');
    const { subject, stats } = card;

    return (
        <button
            type="button"
            onClick={onOpen}
            className="group flex w-full items-center gap-2.5 border-t border-border px-4 py-3 text-left transition-colors hover:bg-muted/50 sm:gap-3"
        >
            <HotTopicRank rank={rank} />
            <span className="relative block h-12 w-14 shrink-0 overflow-hidden rounded-[8px] sm:h-14 sm:w-[84px]" aria-hidden>
                <SubjectImage
                    subjectId={subject.id}
                    alt=""
                    topic={subject.topic}
                    className="transition-transform duration-500 motion-safe:group-hover:scale-[1.06]"
                />
                <TopicIcon
                    color={subject.topic?.colorHex}
                    icon={subject.topic?.icon}
                    size="sm"
                    className="absolute bottom-1 left-1"
                />
            </span>
            <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-[15px] leading-snug sm:block sm:truncate">
                    {localizeText(subject.name, locale)}
                </span>
                <HotTopicFacts card={card} timezone={timezone} locale={locale} size="sm" />
            </span>
            <span className="hidden shrink-0 text-sm font-bold tabular-nums sm:block">
                {t('discussionMinutes', { minutes: stats.minutes })}
            </span>
        </button>
    );
}
