import { City, CouncilMeeting } from "@prisma/client";
import type { PublicAdministrativeBody } from "@/lib/db/types";
import { useSubjectBarHover } from '@/components/meetings/bar/BarHighlightContext';
import { Statistics } from "@/lib/statistics";
import { SubjectWithRelations } from "@/lib/db/subject";
import { surfaceCardClass } from "@/components/ui/surface-card";
import { TopicIcon } from "@/components/TopicIcon";
import { SubjectImage } from "@/components/subject/SubjectImage";
import { subjectCardStats } from "@/lib/subjectCardStats";
import { SubjectStatsRow } from "@/components/subject/SubjectStatsRow";
import { getAgendaLabel, getWithdrawnLabel } from "@/lib/utils/subjects";
import { Link, useRouter } from "@/i18n/routing";
import { subjectTitle, subjectDescription, subjectLocation } from "@/lib/subjectText";
import type { SearchMatches } from "@/lib/search/types";
import { formatDate } from "@/lib/formatters/time";
import { getLocalizedName } from "@/lib/formatters/name";
import { useLocalizeText } from "@/hooks/useLocalizeText";
import { cn } from "@/lib/utils";
import type { PendingKind } from "@/lib/meetingStage";
import { Clock, Loader2, MapPin, ScrollText } from "lucide-react";
import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { meetingDisplayName } from '@/lib/meetingName';
import { AIGeneratedLabel } from "@/components/AIGeneratedLabel";


interface SubjectRowProps {
    subject: SubjectWithRelations & { statistics?: Statistics; matches?: SearchMatches };
    city: City;
    meeting: CouncilMeeting & { administrativeBody?: PublicAdministrativeBody | null };
    /** Show the city / body / date line — off when the row already sits inside a meeting. */
    showContext?: boolean;
    /** What a row says in place of the stats it does not have yet — the meeting's stage decides. */
    pending?: PendingKind | null;
    openInNewTab?: boolean;
    /** The row was opened. Fires for a new tab too, where the Link navigates itself. */
    onOpen?: () => void;
}

/** One fact of the meta line: an icon and its text. */
function MetaItem({ icon: Icon, children }: { icon: typeof MapPin; children: React.ReactNode }) {
    return (
        <span className="flex min-w-0 items-center gap-1">
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{children}</span>
        </span>
    );
}

/**
 * A subject as a single full-width row — the layout the search results use. It carries the
 * same facts as the SubjectCard (topic, context, title, agenda marker, description, location,
 * speaking stats), laid out horizontally. A result list then reads top to bottom,
 * one result per line, instead of as a grid of tiles.
 */
export function SubjectRow({ subject, city, meeting, showContext = true, pending, openInNewTab, onOpen }: SubjectRowProps) {
    const router = useRouter();
    const pathname = usePathname();
    const t = useTranslations("Subject");
    const tStage = useTranslations("meetingStage");
    const locale = useLocale();
    const localize = useLocalizeText();
    const [isLoading, setIsLoading] = useState(false);

    useEffect(() => {
        setIsLoading(false);
    }, [pathname]);

    const href = `/${city.id}/${meeting.id}/subjects/${subject.id}`;

    // Lights this subject's runs on the meeting playback bar; a no-op on
    // pages without one (search, city tabs).
    const barHover = useSubjectBarHover(subject.id);
    const handleClick = (e: React.MouseEvent) => {
        onOpen?.();
        // Let the Link handle it: a new-tab row, or a click whose modifier
        // asks the browser for a new tab or window.
        if (openInNewTab || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        setIsLoading(true);
        router.push(href);
    };

    const stats = subjectCardStats(subject.statistics, subject.contributions?.length);
    const agendaLabel = getAgendaLabel(t, subject);
    const description = subjectDescription(subject, localize);
    const locationText = subjectLocation(subject, localize);
    const context = [
        getLocalizedName(city, locale),
        meeting.administrativeBody ? getLocalizedName(meeting.administrativeBody, locale) : null,
        formatDate(new Date(meeting.dateTime), undefined, locale),
    ].filter(Boolean).join(" · ");

    const isPending = pending != null && stats.minutes === 0 && stats.speakerCount === 0;
    // A transcript on its way promises what the review does: the summary comes after the check.
    const rowNote = pending === 'processing' ? 'review' : pending;

    return (
        <Link
            href={href}
            prefetch={false}
            className="block hover:no-underline"
            onClick={handleClick}
            {...barHover}
            {...(openInNewTab && { target: "_blank", rel: "noopener noreferrer" })}
        >
            <div
                className={cn(
                    surfaceCardClass,
                    "group/row @container relative w-full overflow-hidden transition-shadow duration-300 hover:shadow-md",
                    subject.withdrawn && "opacity-60",
                )}
            >
                {isLoading && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-background/90 backdrop-blur-xs">
                        <Loader2 className="h-6 w-6 animate-spin text-primary" />
                    </div>
                )}

                {/* The illustration has its own cell, at full strength, and the text has the
                    plain card. One grid serves two shapes: a small picture beside the title in a
                    narrow card, and a picture on the card's whole left side in a wide one. The
                    card's width decides, not the screen's, because the meeting page sets two of
                    these side by side. */}
                <div className="grid grid-cols-[minmax(0,1fr)_84px] gap-x-3 p-3.5 @lg:grid-cols-[184px_minmax(0,1fr)] @lg:grid-rows-[auto_1fr] @lg:gap-x-0 @lg:p-0">
                    <div className="relative col-start-2 row-start-1 h-[84px] overflow-hidden rounded-xl @lg:col-start-1 @lg:row-span-2 @lg:h-full @lg:min-h-[132px] @lg:rounded-none">
                        <SubjectImage
                            subjectId={subject.id}
                            alt=""
                            topic={subject.topic}
                            className="absolute inset-0 transition-transform duration-500 motion-safe:group-hover/row:scale-[1.04]"
                        />
                        <TopicIcon
                            color={subject.topic?.colorHex}
                            icon={subject.topic?.icon}
                            size="sm"
                            className="absolute bottom-1.5 left-1.5 @lg:bottom-3 @lg:left-3"
                        />
                    </div>

                    <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1 @lg:col-start-2 @lg:px-5 @lg:pt-4">
                        {(showContext || agendaLabel) && (
                            <div className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                                {[showContext ? context : null, agendaLabel].filter(Boolean).join(" · ")}
                            </div>
                        )}
                        <h3 className="line-clamp-3 text-base font-semibold leading-snug transition-colors duration-300 group-hover/row:text-orange-deep @lg:line-clamp-2 @lg:text-[17px]">
                            {subjectTitle(subject, localize)}
                        </h3>
                    </div>

                    {/* The description is capped near the 60–75 characters a line reads best at. */}
                    <div className="col-span-2 mt-2 flex min-w-0 flex-col gap-2 @lg:col-span-1 @lg:col-start-2 @lg:mt-1 @lg:px-5 @lg:pb-4">
                        {description && (
                            <p className="line-clamp-2 max-w-[72ch] text-sm leading-relaxed text-foreground/75">
                                {description}
                            </p>
                        )}

                        {/* One line of facts: how long, how many spoke, which parties, then where. */}
                        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            {subject.withdrawn ? (
                                <span className="italic">{getWithdrawnLabel(t, subject)}</span>
                            ) : isPending ? (
                                <span className="flex items-center gap-1.5 italic">
                                    {rowNote === 'review' && <Clock className="h-3.5 w-3.5 shrink-0 text-yellow-600" aria-hidden />}
                                    {tStage(`rows.${rowNote}`)}
                                </span>
                            ) : (
                                <SubjectStatsRow stats={stats} minutesText={t("minutesCount", { count: stats.minutes })} />
                            )}
                            {locationText && <MetaItem icon={MapPin}>{locationText}</MetaItem>}
                            {/* The meeting name is context too: on the meeting's own page the h1
                                already says it, so N rows that repeat it say nothing. */}
                            {showContext && <MetaItem icon={ScrollText}>{meetingDisplayName(meeting, locale, city.timezone)}</MetaItem>}
                            {description && <AIGeneratedLabel className="@lg:ml-auto" />}
                        </div>
                    </div>
                </div>
            </div>
        </Link>
    );
}
