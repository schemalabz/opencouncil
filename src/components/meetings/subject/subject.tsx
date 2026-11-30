"use client";
import Map from "@/components/map/map";
import { useBarData } from '@/components/meetings/bar/BarDataContext';
import { useBarHighlightActions } from '@/components/meetings/bar/BarHighlightContext';
import { useBarMode } from '@/components/meetings/bar/PlaybackBar';
import { captureEvent } from '@/lib/analytics/capture';
import { useCouncilMeetingData } from "../CouncilMeetingDataContext";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FileText, MapPin, ScrollText, CheckSquare, Landmark, Loader2, Play } from "lucide-react";
import { DecisionDocumentSheet } from "@/components/meetings/decisions/DecisionDocumentSheet";
import { DecisionCard } from "./DecisionCard";
import { PersonBadge } from "@/components/persons/PersonBadge";
import { Link } from "@/i18n/routing";
import { cn, sortSubjectsByAgendaIndex, subjectToMapFeature } from "@/lib/utils";
import { categorizeSubjects } from "@/lib/utils/subjects";
import { hasExplainPage } from "@/lib/explain/availability";
import { takesNoDecisions } from "@/lib/tasks/pollDecisionsBackoff";
import { takesPlace } from "@/lib/meetingLifecycleRules";
import { notFound } from "next/navigation";
import { SubjectContext } from "./context";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FormattedTextDisplay } from "@/components/FormattedTextDisplay";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { DebugUtterances } from "./DebugUtterances";
import { AIGeneratedBadge } from "@/components/AIGeneratedBadge";
import { GroupedDiscussionNotice } from "./grouped-discussion-notice";
import { ContributionCard } from "./ContributionCard";
import { VotingSection } from "./VotingSection";
import { DiscussionBand, DiscussionStats } from "./DiscussionStats";
import { StatementSpeakers } from "./StatementSpeakers";
import { SubjectSubscribeCard } from "./SubjectSubscribeCard";
import { formatDate, formatRelativeTime } from "@/lib/formatters/time";
import { calculateVoteResult } from "@/lib/utils/votes";
import { useTranslations, useLocale } from "next-intl";
import { requestPollDecisionForSubject, getLastPollTimeForMeeting, getDecisionForSubject } from "@/lib/actions/decisions";
import { useSubjectHeader } from "@/contexts/SubjectHeaderContext";
import { useMeetingStage } from "@/components/meetings/stage/useMeetingStage";
import { PendingNote } from "@/components/meetings/stage/PendingNote";
import { presentationPendingKind } from "@/lib/meetingPresentation";
import { useVideo } from "@/components/meetings/VideoProvider";
import { TopicPill } from "@/components/TopicPill";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { getAgendaFullLabel, getWithdrawnLabel, isRecordSubject } from "@/lib/utils/subjects";
import { SubjectAdminControls } from "./SubjectAdminControls";
import { useTranscriptOptions } from "../options/OptionsContext";
import { useLocalizeText } from "@/hooks/useLocalizeText";
import { getLocalizedName } from "@/lib/formatters/name";
import { voteResultSentence } from '@/lib/utils/votes';
import { namedRows } from '@/lib/votesForViewer';
import { surfaceCardClass, TWO_COLUMN_GRID } from '@/components/ui/surface-card';
import { RailCard } from '@/components/ui/rail-card';
import { MountOnVisible } from '@/components/MountOnVisible';
import { RELATED_SUBJECTS_ID } from '@/components/meetings/subject/relatedSubjectsAnchor';
import { SubjectImage } from '@/components/subject/SubjectImage';
import { SubjectImageAdminControls } from '@/components/subject/SubjectImageAdminControls';
import { adminToolClass } from '@/components/admin/AdminStrip';
import { AIDisclosure } from '@/components/AIDisclosure';
import { noRecordingReason } from '@/lib/meetingLifecycleRules';
import { isTaskFinished } from '@/lib/tasks/types';
import { withDocument } from "@/lib/decisions/document";

/**
 * `related` is the related-subjects section, rendered by the page on the
 * server (RelatedSubjectsSection) and handed in as a slot: this component is
 * a client component, and the section's rows have to be in the HTML.
 */
export default function Subject({ subjectId, highlightedContributionId, related, relatedStrip }: {
    subjectId?: string;
    highlightedContributionId?: string;
    /** The related-subjects section, below the statements. */
    related?: React.ReactNode;
    /** The recurrence strip, under the title's meta row. */
    relatedStrip?: React.ReactNode;
}) {
    const { subjects, getPerson, getParty, meeting, city, taskStatus } = useCouncilMeetingData();
    // What the empty summary and statements say while the meeting is not complete.
    const { presentation, deadline } = useMeetingStage();
    const pending = presentationPendingKind(presentation, meeting);
    const t = useTranslations("Subject");
    const locale = useLocale();
    const localize = useLocalizeText();
    const { setSubjectHeader } = useSubjectHeader();
    const { data: session } = useSession();
    const isSuperAdmin = session?.user?.isSuperAdmin ?? false;
    const { options } = useTranscriptOptions();
    const [isFetchingDecision, setIsFetchingDecision] = useState(false);
    const [documentOpen, setDocumentOpen] = useState(false);
    const [localDecision, setLocalDecision] = useState<{
        ada: string | null;
        decisionNumber: string | null;
        protocolNumber: string | null;
        title: string | null;
        pdfUrl: string;
        publishDate: string | null;
        updatedAt: string | null;
    } | null>(null);
    const [lastSearchedAt, setLastSearchedAt] = useState<string | null>(null);
    const [searchFailed, setSearchFailed] = useState(false);
    // Bumped after an admin regenerates or replaces the illustration, so the
    // <img> refetches past the copy the browser cached.
    const [imageVersion, setImageVersion] = useState<number | undefined>(undefined);

    // If subjectId is provided, find the subject in the context
    const subject = subjectId ? subjects.find(s => s.id === subjectId) : undefined;

    // If no subject is found, return 404
    if (!subject) {
        notFound();
    }

    const {
        topic,
        location,
        description,
        name,
        introducedBy,
        contributions,
        topicImportance,
        proximityImportance,
        discussedIn
    } = subject;

    const totalMinutes = Math.round(subject.statistics?.speakingSeconds ? subject.statistics.speakingSeconds / 60 : 0);
    // Under half a minute there is no discussion to draw.
    const discussion = totalMinutes > 0 ? subject.statistics : undefined;
    const agendaLabel = getAgendaFullLabel(t, subject);

    // Where the subject's discussion starts in the video — the first identified
    // speaker's first utterance, the same lookup every card makes for its own chip.
    const { seekToAndPlay } = useVideo();

    // The bar scopes to this page's subject: its runs stay lit, the rest dims,
    // and the colour language flips to subjects so the answer to "where in the
    // meeting was this discussed" is one glance away.
    const { intervalsBySubject } = useBarData();
    const { setPageHighlight } = useBarHighlightActions();
    const { setMode } = useBarMode();
    // The mode presets once per subject visit; the highlight tracks interval
    // recomputations. Split, so a transcript edit does not silently snap a
    // reader's chosen mode back to subjects.
    useEffect(() => {
        if (subjectId) setMode('subjects');
    }, [subjectId, setMode]);
    useEffect(() => {
        if (!subjectId) return;
        const ranges = intervalsBySubject.get(subjectId);
        setPageHighlight(ranges && ranges.length > 0 ? { key: subjectId, ranges } : null);
        return () => setPageHighlight(null);
    }, [subjectId, intervalsBySubject, setPageHighlight]);

    // Every action on this page carries the same identity triple.
    const captureSubjectAction = (action: string, extra: Record<string, unknown> = {}) =>
        captureEvent('subject_action', {
            action,
            subject_id: subject.id,
            city_id: meeting.cityId,
            meeting_id: meeting.id,
            ...extra,
        });
    const firstSpeakerId = contributions?.find(c => c.speakerId)?.speakerId ?? null;
    const { data: subjectStart, error: subjectStartError } = useSWR<{ startTimestamp: number; endTimestamp: number }>(
        firstSpeakerId ? `/api/subject/${subject.id}/first-utterance/${firstSpeakerId}` : null,
        (url: string) => fetch(url).then(res => res.ok ? res.json() : null),
    );

    // Undefined until the answer comes; null when the subject has no start.
    const subjectStartPending = !!firstSpeakerId && subjectStart === undefined && !subjectStartError;

    // Memoize map features to prevent unnecessary recalculations
    const mapFeatures = useMemo(() => {
        if (!location) return [];
        const feature = subjectToMapFeature(subject);
        return feature ? [feature] : [];
    }, [subject, location]);

    // Calculate vote result from extracted data
    const voteResult = useMemo(
        () => subject.votes && subject.votes.length > 0 ? calculateVoteResult(subject.votes) : null,
        [subject.votes]
    );

    // The effective decision: local override (from polling) or server-rendered
    // The public page shows a document; a decision the office entered has none yet.
    const decision = localDecision || withDocument(subject.decision);

    // The subjects either side of this one, in the order the sidebar lists them:
    // before the agenda, outside it, then the agenda by its numbers.
    const neighbours = useMemo(() => {
        const grouped = categorizeSubjects(subjects);
        const ordered = [...grouped.beforeAgenda, ...grouped.outOfAgenda, ...sortSubjectsByAgendaIndex(grouped.agenda)];
        const index = ordered.findIndex(candidate => candidate.id === subject.id);
        // A subject in no category is in no list to step through.
        if (index === -1) return { previous: null, next: null };
        const step = (candidate: (typeof ordered)[number] | undefined, key: 'previousSubject' | 'nextSubject') =>
            candidate ? { href: `/${city.id}/${meeting.id}/subjects/${candidate.id}`, label: `${t(key)}: ${localize(candidate.name)}` } : null;
        return { previous: step(ordered[index - 1], 'previousSubject'), next: step(ordered[index + 1], 'nextSubject') };
    }, [subjects, subject.id, city.id, meeting.id, t, localize]);

    // One primary action for the whole page, instead of a button row on every
    // card below: jump the video to where this subject starts. Rendered under
    // the title on a phone and at the top of the rail, beside the image, on a
    // wide screen.
    // Sized so both fit one line of the 316px rail: the pair is one control. On a
    // phone they share the line in halves, at a height that a thumb can hit.
    const actions = subjectStart ? (
        <div className="flex gap-1.5">
            <button
                type="button"
                onClick={() => {
                    captureSubjectAction('play_discussion');
                    seekToAndPlay(subjectStart.startTimestamp);
                }}
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-foreground px-2.5 text-[13.5px] lg:h-9 lg:flex-none lg:text-[12.5px] font-bold text-background transition-opacity hover:opacity-90"
            >
                <Play className="h-3.5 w-3.5" aria-hidden />
                {t("watchDiscussion")}
            </button>
            <Link
                href={`/${meeting.cityId}/${meeting.id}/transcript?t=${Math.floor(subjectStart.startTimestamp)}`}
                onClick={() => captureSubjectAction('open_transcript')}
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2.5 text-[13.5px] lg:h-9 lg:flex-none lg:text-[12.5px] font-semibold text-foreground hover:no-underline"
            >
                <FileText className="h-4 w-4" aria-hidden />
                {t("transcript")}
            </Link>
        </div>
    ) : null;

    // Push subject info to the header breadcrumb (display-only, so localized)
    useEffect(() => {
        setSubjectHeader({
            name: localize(name),
            topicIcon: topic?.icon ?? undefined,
            topicColor: topic?.colorHex ?? undefined,
            previous: neighbours.previous,
            next: neighbours.next,
        });
        return () => setSubjectHeader(null);
    }, [name, topic?.icon, topic?.colorHex, neighbours, setSubjectHeader, localize]);

    // Whether a poll for this subject can actually run. isRecordSubject is the
    // in-memory twin of the rule the poll itself applies, and the poll refuses a
    // city with no Diavgeia organisation before it dispatches — so both belong
    // here, or the card offers a button whose only outcome is a refusal.
    // A meeting that takes no decisions (a secondary body's among them, #829): no card, no button.
    // A meeting that did not take place (postponed or cancelled) has no decisions either: no button.
    const noDecisions = takesNoDecisions(meeting);
    const canPoll = isRecordSubject(subject) && !subject.withdrawn && !subject.noDecision && !!city.diavgeiaUid && !noDecisions && takesPlace(meeting);

    // Fetch last poll time on mount when there's no decision
    useEffect(() => {
        if (canPoll && !subject.decision?.pdfUrl) {
            getLastPollTimeForMeeting(meeting.id, meeting.cityId).then(setLastSearchedAt);
        }
    }, [canPoll, subject.decision?.pdfUrl, meeting.id, meeting.cityId]);

    const handleFetchDecision = useCallback(async () => {
        captureSubjectAction('fetch_decision');
        setSearchFailed(false);
        setIsFetchingDecision(true);
        try {
            const result = await requestPollDecisionForSubject(subject.id);
            // No search started; SubjectPollStart lists the reasons.
            if (result.status === 'refused') {
                setSearchFailed(true);
                return;
            }

            // Poll for task completion
            const taskUrl = `/api/cities/${result.cityId}/meetings/${result.meetingId}/taskStatuses/${result.taskId}`;
            for (let i = 0; i < 30; i++) {
                await new Promise(resolve => setTimeout(resolve, 2000));
                try {
                    const response = await fetch(taskUrl);
                    if (response.ok) {
                        const taskStatus = await response.json();
                        if (isTaskFinished(taskStatus.status)) {
                            break;
                        }
                    }
                } catch {
                    // Continue polling on network errors
                }
            }

            // Fetch the decision (may or may not exist after polling)
            const fetched = await getDecisionForSubject(subject.id);
            if (fetched) {
                setLocalDecision(fetched);
            }
            setLastSearchedAt(new Date().toISOString());
        } catch {
            // Only a completed search may write the timestamp. Reporting one that
            // did not happen is what kept this path's failures invisible.
            setSearchFailed(true);
        } finally {
            setIsFetchingDecision(false);
        }
    }, [subject.id]);

    return (
        <div className="min-h-screen bg-background">
            {/* Main Content */}
            {/* max-w-4xl was the old single-column reading width; the two-column layout
                earns more — the rail takes 316px and the prose caps itself in ch. */}
            {/* The subject's own title, and the page's h1 — it used to live only in the
                header bar, at the size that bar gives a page label. The topic names
                itself above it. The three sit on the foot of the illustration, on a
                gradient, as they do on the landing card. The illustration runs edge to
                edge as a banner: a low minimum height, cropped from the middle, so the
                summary starts on the first screen. A long title makes the banner taller.
                Its text keeps to the reading column below, so the title starts where the
                summary does. The band on its foot is the discussion: each party's share
                of the time.
                `group` + `relative` is what the admin overlay hangs off. */}
            <header className="group relative flex min-h-52 w-full flex-col justify-end overflow-hidden bg-muted md:min-h-64 lg:min-h-72">
                <SubjectImage subjectId={subject.id} alt="" topic={topic} version={imageVersion} loading="eager" className="absolute inset-0" />
                {/* The middle stop is at the first line of the text, at the end of the top
                    padding: the gradient fades only above the text, however long the title is. */}
                <div className="relative bg-linear-to-t/srgb from-black/85 via-black/55 via-[percentage:calc(100%-2.5rem)] to-transparent pt-10 text-white md:via-[percentage:calc(100%-5rem)] md:pt-20">
                    <div className="relative mx-auto max-w-6xl px-3 pb-5 pr-12 md:px-6 md:pb-6 md:pr-16">
                        {topic && (
                            <TopicPill label={getLocalizedName(topic, locale)} icon={topic.icon} colorHex={topic.colorHex} />
                        )}
                        <h1 className="mt-3 text-balance text-2xl font-bold leading-tight tracking-tight text-white md:text-3xl md:leading-9">
                            {localize(name)}
                        </h1>
                        <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                            {agendaLabel !== null && (
                                <span className="inline-flex h-5 items-center rounded-[4px] bg-white/20 px-2 text-[10.5px] font-bold text-white">
                                    {agendaLabel}
                                </span>
                            )}
                            <span className="text-xs text-white/85">
                                {formatDate(new Date(meeting.dateTime), undefined, locale)}
                            </span>
                            {totalMinutes > 0 && (
                                <span className="text-xs text-white/85">
                                    {t("speakers", { count: subject.statistics?.people?.length || contributions?.length || 0 })}
                                    {' · '}
                                    {t("minutesCount", { count: totalMinutes })}
                                </span>
                            )}
                        </div>
                        {relatedStrip}
                        {/* One robot for the picture and the summary alike; the badge beside
                            the summary still names the text it sits next to. */}
                        <AIDisclosure className="absolute bottom-5 right-3 md:bottom-6 md:right-6" />
                    </div>
                </div>
                {discussion && <DiscussionBand statistics={discussion} className="absolute inset-x-0 bottom-0 h-1.5 bg-white/30" />}
                {isSuperAdmin && (
                    <SubjectImageAdminControls subjectId={subject.id} onChanged={() => setImageVersion(Date.now())}>
                        {/* The metadata dialog's trigger rides in the same strip, as one more tool. */}
                        <SubjectAdminControls
                            subject={subject}
                            cityId={meeting.cityId}
                            meetingId={meeting.id}
                            className={cn(adminToolClass, 'w-8 px-0')}
                        />
                    </SubjectImageAdminControls>
                )}
            </header>
            {/* The page in two columns: the content — summary, context, the
                τοποθετήσεις — and a quiet rail of facts beside it. The old page
                stacked everything as identical collapsibles, which buried the
                discussion (the actual meat) under closed boxes. A flex gap, not
                space-y: the phone-only actions are display:none on a wide screen,
                and space-y would still count them. */}
            <div className="mx-auto flex max-w-6xl flex-col gap-6 px-3 py-4 md:px-6 md:py-6">
                {/* Holds the buttons' line while their target loads, so the summary under
                    it does not jump when they appear. */}
                {(actions || subjectStartPending) && <div className="h-11 lg:hidden">{actions}</div>}
                <div className={TWO_COLUMN_GRID}>
                    {/* A flex gap, not space-y: the phone-only strips are display:none on a
                        wide screen, and space-y would still count them and push the summary
                        down, off the level the rail's top sits at. */}
                    <div className="flex min-w-0 flex-col gap-9">
                        {/* Withdrawn notice */}
                        {subject.withdrawn && (
                            <div className="rounded-lg border border-muted bg-muted/30 px-4 py-3 text-sm text-muted-foreground italic">
                                {getWithdrawnLabel(t, subject, 'long')}
                            </div>
                        )}

                        {/* Grouped Discussion Notice */}
                        {discussedIn && (
                            <GroupedDiscussionNotice primarySubject={discussedIn} />
                        )}

                        {decision && (
                            <DecisionDocumentSheet
                                open={documentOpen}
                                onOpenChange={setDocumentOpen}
                                title={decision.title}
                                decisionNumber={decision.decisionNumber}
                                pdfUrl={decision.pdfUrl}
                                ada={decision.ada}
                            />
                        )}

                        {description ? (
                            <section>
                                <SectionHead title={t("summary")} />
                                {/* The first paragraph says what the subject is, so it reads
                                    as the lead: larger, and in the full ink. */}
                                <div className={cn(
                                    "mt-3 max-w-[70ch] [&>.prose]:text-base [&>.prose]:leading-[1.65] [&>.prose]:text-foreground/85 md:[&>.prose]:text-[15px]",
                                    "[&>.prose>:first-child]:mt-0 [&>.prose>:first-child]:text-[17px] [&>.prose>:first-child]:leading-[1.6] [&>.prose>:first-child]:text-foreground md:[&>.prose>:first-child]:text-lg",
                                )}>
                                    <FormattedTextDisplay
                                        text={description}
                                        meetingId={meeting.id}
                                        cityId={meeting.cityId}
                                        linkColor="black"
                                    />
                                </div>
                            </section>
                        ) : pending && (
                            <section>
                                <SectionHead title={t("summary")} />
                                <PendingNote what="summary" kind={pending} deadline={deadline} className="mt-4" />
                            </section>
                        )}

                        <SubjectSubscribeCard subject={subject} />

                        {/* The rail stacks last on a phone, so the decision and the figures
                            of the discussion get their own slot here: after the summary,
                            which is what the reader came for, and before the statements.
                            Shut, the decision is the ΑΔΑ and a chevron; open, it is the
                            whole record the rail shows. */}
                        {(discussion || (decision && !noDecisions)) && (
                            <div className="flex flex-col gap-3.5 lg:hidden">
                                {decision && !noDecisions && (
                                    <DecisionCard
                                        decision={decision}
                                        locale={locale}
                                        collapsible
                                        onView={() => {
                                            captureSubjectAction('decision_pdf', { surface: 'mobile_strip' });
                                            setDocumentOpen(true);
                                        }}
                                    />
                                )}
                                {discussion && (
                                    <div className={cn(surfaceCardClass, "p-4")}>
                                        <DiscussionStats statistics={discussion} />
                                    </div>
                                )}
                            </div>
                        )}

                        {subject.context && (
                            <SubjectContext subject={subject} />
                        )}

                        <section>
                            <SectionHead title={t("statements")} count={contributions?.length || 0} aiNotice={false} />
                            {(!contributions || contributions.length === 0) ? (
                                pending
                                    ? <PendingNote what="statements" kind={pending} deadline={deadline} className="mt-4" />
                                    : <p className="mt-4 text-sm text-muted-foreground">{t(
                                        noRecordingReason(meeting) === null ? "noStatements"
                                            : noRecordingReason(meeting) === 'byCirculation' ? "noStatementsByCirculation"
                                                : "noStatementsNotRecorded",
                                    )}</p>
                            ) : (
                                <>
                                    <StatementSpeakers
                                        contributions={contributions}
                                        getPerson={getPerson}
                                        subjectId={subject.id}
                                        cityId={meeting.cityId}
                                        meetingId={meeting.id}
                                        speakerUnverified={!taskStatus.reviewedByPerson}
                                    />
                                    <div className="siblings:border-t siblings:border-b-0 siblings:border-border">
                                        {contributions.map(contribution => (
                                            <ContributionCard
                                                roleCity={city}
                                                key={contribution.id}
                                                contribution={contribution}
                                                highlighted={contribution.id === highlightedContributionId}
                                                subjectId={subject.id}
                                                meeting={meeting}
                                                speaker={contribution.speakerId ? getPerson(contribution.speakerId) ?? null : null}
                                                isIntroducer={!!contribution.speakerId && contribution.speakerId === introducedBy?.id}
                                                speakerUnverified={!taskStatus.reviewedByPerson}
                                            />
                                        ))}
                                    </div>
                                </>
                            )}
                        </section>

                        <div id={RELATED_SUBJECTS_ID}>{related}</div>
                    </div>

                    <aside className="flex min-w-0 flex-col gap-3.5">
                        {actions && <div className="hidden lg:block">{actions}</div>}
                        {discussion && (
                            <RailCard title={t("discussionCard")} className="hidden lg:block">
                                <DiscussionStats statistics={discussion} />
                            </RailCard>
                        )}

                        {introducedBy && (
                            <RailCard title={t("introducer")}>
                                <PersonBadge roleCity={city} person={introducedBy} />
                            </RailCard>
                        )}

                        {/* Always present, so a reader learns where decisions live even on
                            the subjects that never get one. With a decision the rail
                            shows the shared card, and the phone gets its own shut copy
                            at the top of the page; without one there is nothing to
                            hoist, so this stays where the rail puts it. */}
                        {noDecisions ? null : decision ? (
                            <DecisionCard
                                id="decision"
                                decision={decision}
                                locale={locale}
                                className="hidden lg:block"
                                onView={() => {
                                    captureSubjectAction('decision_pdf', { surface: 'rail' });
                                    setDocumentOpen(true);
                                }}
                            />
                        ) : (
                            <RailCard id="decision" title={t("decision")}>
                                {subject.nonAgendaReason === 'beforeAgenda' ? (
                                    <p className="pt-1 text-sm text-muted-foreground">
                                        {t("noDecisionBeforeAgenda")}
                                        {hasExplainPage(city.realm) && (
                                            <>
                                                {' '}
                                                <Link
                                                    href="/explain#domi-synedriasis"
                                                    onClick={() => captureSubjectAction('why_no_decision')}
                                                    className="font-semibold text-orange-deep hover:underline"
                                                >
                                                    {t("learnWhy")}
                                                </Link>
                                            </>
                                        )}
                                    </p>
                                ) : subject.withdrawn ? (
                                    <p className="pt-1 text-sm text-muted-foreground">{getWithdrawnLabel(t, subject, 'long')}</p>
                                ) : subject.noDecision ? (
                                    <p className="pt-1 text-sm text-muted-foreground">{t("noDecisionTaken")}</p>
                                ) : (
                                    <div className={`space-y-3 pt-1 ${canPoll ? 'text-center' : ''}`}>
                                        <p className="text-sm text-muted-foreground">{t("noDecisionDescription")}</p>
                                        {canPoll && (isFetchingDecision ? (
                                            <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                                                <Loader2 className="w-4 h-4 animate-spin" />
                                                {t("searchingDecision")}
                                            </div>
                                        ) : (
                                            <Button variant="outline" size="sm" onClick={handleFetchDecision}>
                                                <Landmark className="w-4 h-4 mr-2" />
                                                {t("fetchDecision")}
                                            </Button>
                                        ))}
                                        {canPoll && searchFailed && !isFetchingDecision && (
                                            <p className="text-xs text-destructive">{t("searchDecisionFailed")}</p>
                                        )}
                                        {canPoll && lastSearchedAt && !isFetchingDecision && (
                                            <p className="text-xs text-muted-foreground">
                                                {t("lastSearched", { time: formatRelativeTime(new Date(lastSearchedAt), locale) })}
                                            </p>
                                        )}
                                    </div>
                                )}
                            </RailCard>
                        )}

                        {location && (
                            <RailCard title={t("locationCardTitle")}>
                                <MountOnVisible>
                                <div className="h-[150px] overflow-hidden rounded-[10px] border border-border">
                                    <Map
                                        authorityType={city.authorityType}
                                        center={location.coordinates ? [location.coordinates.x, location.coordinates.y] : undefined}
                                        zoom={15}
                                        features={mapFeatures}
                                    />
                                </div>
                                </MountOnVisible>
                                <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
                                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                                    {location.text}
                                </p>
                            </RailCard>
                        )}
                    </aside>
                </div>

                {/* Voting Section (skip for withdrawn subjects; counselors only, hidden from the public) */}
                {!subject.withdrawn && options.editsAllowed && <CollapsibleCard
                    icon={<CheckSquare className="w-4 h-4" />}
                    title={
                        voteResult && voteResult.totalVotes > 0 ? (
                            <span className="flex items-center gap-2">
                                {t("voting")}
                                <Badge variant="secondary" className="text-xs">
                                    {voteResultSentence(t, voteResult)}
                                </Badge>
                            </span>
                        ) : t("voting")
                    }
                    defaultOpen={false}
                >
                    <VotingSection subjectId={subject.id} votes={namedRows(subject.votes)} attendance={namedRows(subject.attendance)} />
                </CollapsibleCard>}

                {/* Admin Section - internal signals, only for users authorized to edit */}
                {options.editsAllowed && (topicImportance || proximityImportance) && (
                    <CollapsibleCard
                        icon={<ScrollText className="w-4 h-4" />}
                        title={t("adminDetails")}
                    >
                        <div className="p-4 space-y-4">
                            {/* Notification Importance */}
                            <div className="space-y-2">
                                <div className="text-sm font-medium">{t("notificationImportance")}</div>
                                <p className="text-xs text-muted-foreground">
                                    {t("notificationImportanceDescription")}
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    {topicImportance && (
                                        <Badge variant="secondary">
                                            {t("topicImportanceLabel")}: {t(`topicImportance.${topicImportance}`)}
                                        </Badge>
                                    )}
                                    {proximityImportance && (
                                        <Badge variant="secondary">
                                            {t("proximityImportanceLabel")}: {t(`proximityImportance.${proximityImportance}`)}
                                        </Badge>
                                    )}
                                </div>
                            </div>

                            {/* Debug Utterances - Superadmin only */}
                            <DebugUtterances subjectId={subject.id} />
                        </div>
                    </CollapsibleCard>
                )}
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* The redesigned page's small pieces                                  */
/* ------------------------------------------------------------------ */

/**
 * A section's heading: title, optional count, and the AI notice. The statements
 * section turns the notice off, because each contribution card carries its own.
 */
function SectionHead({ title, count, aiNotice = true }: { title: string; count?: number; aiNotice?: boolean }) {
    return (
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="m-0! text-left! tracking-[.01em]">
                {title}
                {count !== undefined && <span className="ml-1.5 font-normal text-muted-foreground">({count})</span>}
            </h2>
            {aiNotice && <AIGeneratedBadge />}
        </div>
    );
}
