"use client";
import SpeakerSegment from "./SpeakerSegment";
import { useEffect, useRef, useMemo, useState } from 'react';
import { useVideoActions } from "../VideoProvider";
import { debounce, joinTranscriptSegments } from '@/lib/utils';
import { useCouncilMeetingData } from "../CouncilMeetingDataContext";
import { Clock, ScrollText } from "lucide-react";
import { useTranscriptOptions } from "../options/OptionsContext";
import { useSearchParams } from "next/navigation";
import { useHighlight } from "../HighlightContext";
import { useTranslations } from 'next-intl';
import { UnverifiedTranscriptBanner, BANNER_HEIGHT_FULL } from "./UnverifiedTranscriptBanner";
import { UtteranceContextMenu } from "./UtteranceContextMenu";
import { getScrollContainer } from "@/lib/utils/scrollAnchor";
import { ExcerptSelectionToolbar, useExcerptSources } from '@/components/sharing/ExcerptSelectionToolbar';
import { ExcerptRangeHighlight } from '@/components/sharing/ExcerptRangeHighlight';
import { parseExcerptSelector } from '@/lib/sharing/excerptSelector';
import { noRecordingReason } from "@/lib/meetingLifecycleRules";
import { FindReplaceProvider, useFindReplace } from "./FindReplaceContext";
import { FindReplacePanel } from "./FindReplacePanel";

// Helper functions for speaker segment identification and parsing
const SPEAKER_SEGMENT_PREFIX = 'speaker-segment-';

const isSpeakerSegmentElement = (element: Element): boolean => {
    return Boolean(element.id && element.id.startsWith(SPEAKER_SEGMENT_PREFIX));
};

const parseSegmentIndex = (elementId: string): number => {
    return parseInt(elementId.split('-')[2], 10);
};

const createSegmentId = (index: number): string => {
    return `${SPEAKER_SEGMENT_PREFIX}${index}`;
};

// Cmd/Ctrl+F shortcut. Listens at the document level so it works regardless
// of focus, but only when editing mode is active — outside edit mode we let
// the browser's native find dialog handle it.
function FindShortcut() {
    const { openWithPrefill } = useFindReplace();
    const { options } = useTranscriptOptions();
    useEffect(() => {
        if (!options.editable) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                // Browser-like behaviour: if the user has selected text either
                // on the page (e.g. inside Highlight mode) OR inside an
                // edit-mode textarea, pre-fill the search box with it and
                // focus the replace input. Otherwise focus the search input.
                let selected = window.getSelection()?.toString() ?? '';
                if (!selected) {
                    const active = document.activeElement;
                    if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
                        const { selectionStart, selectionEnd, value } = active;
                        if (selectionStart != null && selectionEnd != null && selectionEnd > selectionStart) {
                            selected = value.slice(selectionStart, selectionEnd);
                        }
                    }
                }
                openWithPrefill(selected);
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [openWithPrefill, options.editable]);
    return null;
}

export default function Transcript() {
    const { transcript: speakerSegments, getHighlight, taskStatus, transcriptHiddenForReview, meeting } = useCouncilMeetingData();
    const { options } = useTranscriptOptions();
    const tTranscript = useTranslations('transcript');
    const t = useTranslations('Common');
    // The actions context, not the reactive one: this component must not
    // re-render on every playback tick just to hold the setter.
    const { setCurrentScrollInterval } = useVideoActions();
    const { enterEditMode, editingHighlight } = useHighlight();
    const containerRef = useRef<HTMLDivElement>(null);
    const [bannerHeight, setBannerHeight] = useState(BANNER_HEIGHT_FULL);
    const [isScrolled, setIsScrolled] = useState(false);
    const searchParams = useSearchParams();
    // A shared excerpt is checked in the locale it was shared in: a reader on
    // the other Serbian script sees other words, but the same passage.
    const excerptLocale = useMemo(() => parseExcerptSelector(new URLSearchParams(searchParams.toString()))?.textLocale, [searchParams]);
    const excerptSources = useExcerptSources(excerptLocale);
    const canShareExcerpt = meeting.released && !editingHighlight && !transcriptHiddenForReview;

    // Check if transcript is unverified (humanReview not completed)
    const isUnverified = !taskStatus.humanReview && !options.editsAllowed;

    // Join segments if not in edit mode
    const displayedSegments = useMemo(() => {
        return options.editable ? speakerSegments : joinTranscriptSegments(speakerSegments);
    }, [speakerSegments, options.editable]);

    // Track scroll state for banner minimization via scroll container
    useEffect(() => {
        const container = getScrollContainer(containerRef.current);
        if (!container) return;

        const handleScroll = () => {
            setIsScrolled(container.scrollTop > 50);
        };

        container.addEventListener('scroll', handleScroll, { passive: true });
        return () => container.removeEventListener('scroll', handleScroll);
    }, []);

    // Handle highlight editing initialization from URL. Enter edit mode only
    // when the highlight param *newly appears or changes* — tracked via a ref.
    // Without this guard, clearing editingHighlight elsewhere (exitEditMode)
    // while the param is still mid-removal would re-trigger this effect and
    // immediately re-enter edit mode.
    const prevHighlightParamRef = useRef<string | null>(null);
    useEffect(() => {
        const highlightId = searchParams.get('highlight');
        const prevParam = prevHighlightParamRef.current;
        prevHighlightParamRef.current = highlightId;
        if (highlightId && highlightId !== prevParam && highlightId !== editingHighlight?.id) {
            const highlight = getHighlight(highlightId);
            if (highlight) {
                enterEditMode(highlight);
            }
        }
    }, [searchParams, getHighlight, enterEditMode, editingHighlight?.id]);

    // Store displayedSegments in a ref for stable IntersectionObserver callback
    const displayedSegmentsRef = useRef(displayedSegments);
    displayedSegmentsRef.current = displayedSegments;

    // Store setCurrentScrollInterval in a ref for stable access from observer callback
    const setCurrentScrollIntervalRef = useRef(setCurrentScrollInterval);
    setCurrentScrollIntervalRef.current = setCurrentScrollInterval;

    const debouncedSetCurrentScrollInterval = useMemo(
        () => debounce((interval: [number, number]) => {
            setCurrentScrollIntervalRef.current(interval);
        }, 500),
        []
    );

    // The band marks what THIS page shows; leaving the page, the bar must not
    // keep a stale reading-position stripe. Unmount-only — the observer effect
    // below re-runs on edits and must not blank the band mid-read.
    useEffect(() => () => setCurrentScrollIntervalRef.current([0, 0]), []);

    // IntersectionObserver ONLY for currentScrollInterval tracking (used by CurrentTimeButton).
    // No state updates — only refs and debounced callbacks. This means scrolling causes
    // ZERO React re-renders.
    useEffect(() => {
        if (!containerRef.current) return;

        const visibleSegments = new Set<number>();

        const observer = new IntersectionObserver((entries) => {
            let hasChanges = false;

            entries.forEach((entry) => {
                if (!isSpeakerSegmentElement(entry.target)) return;
                const segmentIndex = parseSegmentIndex(entry.target.id);

                if (entry.isIntersecting && !visibleSegments.has(segmentIndex)) {
                    visibleSegments.add(segmentIndex);
                    hasChanges = true;
                } else if (!entry.isIntersecting && visibleSegments.has(segmentIndex)) {
                    visibleSegments.delete(segmentIndex);
                    hasChanges = true;
                }
            });

            if (hasChanges) {
                const indices = Array.from(visibleSegments).sort((a, b) => a - b);
                const segments = indices.map(i => displayedSegmentsRef.current[i]).filter(Boolean);
                if (segments.length > 0) {
                    debouncedSetCurrentScrollInterval([
                        segments[0].startTimestamp,
                        segments[segments.length - 1].endTimestamp,
                    ]);
                }
            }
        }, {
            root: null,
            rootMargin: '200px',
            threshold: 0,
        });

        Array.from(containerRef.current.children).forEach((child) => {
            if (isSpeakerSegmentElement(child)) {
                observer.observe(child);
            }
        });

        return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [displayedSegments]);

    if (displayedSegments.length === 0) {
        if (transcriptHiddenForReview) {
            return <div className="container py-8">
                <Clock className="w-12 h-12 mx-auto text-muted-foreground" />
                <div className="text-center text-base font-medium text-muted-foreground pt-4">
                    {tTranscript('hiddenForReview.title')}
                </div>
                <div className="text-center text-sm text-muted-foreground pt-2">
                    {tTranscript('hiddenForReview.description')}
                </div>
            </div>
        }
        return <div className="container py-8">
            <ScrollText className="w-12 h-12 mx-auto text-muted-foreground" />
            <div className="text-center text-base text-muted-foreground py-8">
                {tTranscript(
                    noRecordingReason(meeting) === null ? 'notAvailable'
                        : noRecordingReason(meeting) === 'byCirculation' ? 'byCirculation'
                            : 'notRecorded',
                )}
            </div>
        </div>
    }

    return (
        <FindReplaceProvider>
            <div className="container px-2 sm:px-4 md:px-6" style={isUnverified ? { '--banner-offset': bannerHeight } as React.CSSProperties : undefined}>
                <h2 className="sr-only">{t('transcript')}</h2>
                {isUnverified && (
                    <UnverifiedTranscriptBanner
                        isScrolled={isScrolled}
                        onBannerHeightChange={setBannerHeight}
                    />
                )}
                <FindShortcut />
                <FindReplacePanel />
                <ExcerptRangeHighlight sources={excerptSources} rootRef={containerRef}>
                <UtteranceContextMenu canShareExcerpt={canShareExcerpt}>
                    <div ref={containerRef} data-excerpt-root role="list" aria-label={t('transcript')}>
                    {displayedSegments.map((segment, index: number) => (
                        <div
                            key={segment.id}
                            id={createSegmentId(index)}
                            className="content-visibility-auto"
                            role="listitem"
                        >
                            <SpeakerSegment
                                segment={segment}
                                isFirstSegment={index === 0}
                                canShare={canShareExcerpt}
                            />
                        </div>
                    ))}
                    </div>
                </UtteranceContextMenu>
                </ExcerptRangeHighlight>
                <ExcerptSelectionToolbar rootRef={containerRef} disabled={!canShareExcerpt} editable={options.editable} />
            </div>
        </FindReplaceProvider>
    );
}
