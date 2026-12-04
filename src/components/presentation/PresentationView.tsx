"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlarmClock, ChevronLeft, ChevronRight, Maximize, Minimize, Presentation, X } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/routing";
import { CouncilMeetingWithAdminBody } from "@/lib/db/meetings";
import { CityWithGeometry } from "@/lib/db/cities";
import { SubjectWithRelations } from "@/lib/db/subject";
import { useSpeakerTimer } from "@/hooks/useSpeakerTimer";
import { presetForKeyCode } from "@/lib/speakerTimer";
import KeyHint from "./KeyHint";
import MeetingInfoSlide from "./MeetingInfoSlide";
import SlideHeader from "./SlideHeader";
import SpeakerTimer from "./SpeakerTimer";
import SubjectSlide from "./SubjectSlide";

interface PresentationViewProps {
    meeting: CouncilMeetingWithAdminBody;
    city: CityWithGeometry;
    agendaSubjects: SubjectWithRelations[];
    backHref: string;
}

export default function PresentationView({
    meeting,
    city,
    agendaSubjects,
    backHref,
}: PresentationViewProps) {
    const t = useTranslations("presentation");
    const router = useRouter();
    const containerRef = useRef<HTMLDivElement>(null);
    const [index, setIndex] = useState(0);
    const [isFullscreen, setIsFullscreen] = useState(false);
    // Clock only: for a screen in the room that shows only the speaker timer.
    const [clockOnly, setClockOnly] = useState(false);
    const timer = useSpeakerTimer();
    const { reset: resetTimer, toggle: toggleTimer, startCountdown } = timer;
    const total = agendaSubjects.length + 1;

    // Each subject starts with a fresh timer. The selected countdown stays.
    useEffect(() => {
        resetTimer();
    }, [index, resetTimer]);

    const goPrev = useCallback(() => {
        setIndex((i) => Math.max(0, i - 1));
    }, []);

    const goNext = useCallback(() => {
        setIndex((i) => Math.min(total - 1, i + 1));
    }, [total]);

    const exit = useCallback(() => {
        if (typeof document !== "undefined" && document.fullscreenElement) {
            document.exitFullscreen().catch(() => { });
        }
        router.push(backHref);
    }, [router, backHref]);

    useEffect(() => {
        const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
        onChange();
        document.addEventListener("fullscreenchange", onChange);
        return () => document.removeEventListener("fullscreenchange", onChange);
    }, []);

    const requestFs = useCallback(() => {
        const el = containerRef.current;
        if (!el || !el.requestFullscreen) return Promise.resolve();
        if (document.fullscreenElement) return Promise.resolve();
        return el.requestFullscreen().catch(() => { });
    }, []);

    const toggleFullscreen = useCallback(() => {
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => { });
        } else {
            requestFs();
        }
    }, [requestFs]);

    // Browsers require a user gesture to enter fullscreen. Try once on mount,
    // then fall back to the first user interaction if that initial call was
    // blocked (e.g. direct URL navigation without a click).
    useEffect(() => {
        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            window.removeEventListener("pointerdown", onFirstGesture);
            window.removeEventListener("keydown", onFirstGesture);
        };
        const onFirstGesture = () => {
            requestFs();
            cleanup();
        };

        requestFs().then(() => {
            if (!cleaned && document.fullscreenElement) cleanup();
        });
        window.addEventListener("pointerdown", onFirstGesture);
        window.addEventListener("keydown", onFirstGesture);

        return cleanup;
    }, [requestFs]);

    // Shortcuts match keys by position (e.code), so they work with a Greek layout.
    // The timer keys act only while the timer is on screen.
    const timerShown = clockOnly || index > 0;
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            // The timer keys leave browser shortcuts (Ctrl+R, Ctrl+C) alone;
            // the slide keys below act with a modifier too, as before.
            if (!(e.ctrlKey || e.metaKey || e.altKey)) {
                if (e.code === "Space") {
                    // Also keeps Space from pressing the focused button: a focused
                    // preset would restart the countdown.
                    e.preventDefault();
                    if (timerShown && !e.repeat) toggleTimer();
                    return;
                }
                if (e.code === "KeyC") {
                    if (!e.repeat) setClockOnly((on) => !on);
                    return;
                }
                const preset = presetForKeyCode(e.code);
                if (timerShown && preset !== null) {
                    if (!e.repeat) startCountdown(preset);
                    return;
                }
                if (timerShown && e.code === "KeyR") {
                    resetTimer();
                    return;
                }
            }
            // In clock only there are no slides, and a slide change would reset the timer.
            if (clockOnly) return;
            if (
                e.key === "ArrowLeft" ||
                e.key === "ArrowUp" ||
                e.key === "PageUp"
            ) {
                e.preventDefault();
                goPrev();
            } else if (
                e.key === "ArrowRight" ||
                e.key === "ArrowDown" ||
                e.key === "PageDown"
            ) {
                e.preventDefault();
                goNext();
            }
            // Esc is left for the browser to exit fullscreen; use the X button to exit the presentation.
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [goPrev, goNext, clockOnly, timerShown, toggleTimer, startCountdown, resetTimer]);

    const canGoPrev = index > 0;
    const canGoNext = index < total - 1;

    const currentSubject = index > 0 ? agendaSubjects[index - 1] : null;
    const positionLabel = index === 0
        ? t("intro")
        : t("position", { index, total: agendaSubjects.length });

    const iconButtonClass = "p-1.5 rounded-md text-muted-foreground/60 hover:text-foreground hover:bg-accent/10 transition-colors cursor-pointer";
    const fullscreenLabel = isFullscreen ? t("exitFullscreen") : t("enterFullscreen");
    const clockOnlyLabel = clockOnly ? t("showSlides") : t("clockOnly");

    return (
        <div
            ref={containerRef}
            className="fixed inset-0 bg-background text-foreground flex flex-col overflow-hidden"
        >
            <div className="absolute top-3 right-3 z-30 flex items-center gap-1">
                {/* Labelled, not icon-only: the president must find it without help. */}
                <button
                    type="button"
                    onClick={() => setClockOnly((on) => !on)}
                    aria-keyshortcuts="C"
                    className="mr-2 flex items-center gap-2 px-3 py-2 rounded-md border border-border text-sm text-muted-foreground hover:text-foreground hover:bg-accent/10 transition-colors cursor-pointer"
                >
                    {clockOnly ? <Presentation className="w-4 h-4" /> : <AlarmClock className="w-4 h-4" />}
                    {clockOnlyLabel}
                    <KeyHint>C</KeyHint>
                </button>
                <button
                    type="button"
                    onClick={toggleFullscreen}
                    aria-label={fullscreenLabel}
                    title={fullscreenLabel}
                    className={iconButtonClass}
                >
                    {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
                </button>
                <button
                    type="button"
                    onClick={exit}
                    aria-label={t("exitPresentation")}
                    title={t("exit")}
                    className={iconButtonClass}
                >
                    <X className="w-4 h-4" />
                    <span className="sr-only">{t("exit")}</span>
                </button>
            </div>

            {clockOnly ? (
                <div className="flex-1 min-h-0 flex items-center justify-center">
                    <SpeakerTimer timer={timer} variant="clock" />
                </div>
            ) : (
                <>
                    <NavClickZone side="left" onClick={goPrev} enabled={canGoPrev} />
                    <NavClickZone side="right" onClick={goNext} enabled={canGoNext} />

                    <div className="relative z-10 pointer-events-none flex-shrink-0">
                        <SlideHeader city={city} />
                    </div>

                    <div className="relative z-10 flex-1 min-h-0 overflow-hidden pointer-events-none">
                        <AnimatePresence mode="wait">
                            <motion.div
                                key={index}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.25 }}
                                className="absolute inset-0 [&_button]:pointer-events-auto"
                            >
                                {currentSubject ? (
                                    <SubjectSlide key={currentSubject.id} subject={currentSubject} roleCity={city} timer={timer} />
                                ) : (
                                    <MeetingInfoSlide
                                        meeting={meeting}
                                        city={city}
                                        agendaCount={agendaSubjects.length}
                                    />
                                )}
                            </motion.div>
                        </AnimatePresence>
                    </div>

                    <div className="absolute bottom-3 right-4 z-20 text-base text-muted-foreground font-mono tabular-nums pointer-events-none">
                        {positionLabel}
                    </div>
                </>
            )}

            {/* The logo stays off the clock-only screen: that screen shows the clock and nothing else. */}
            <div className={`relative z-20 flex items-center justify-center gap-2 py-3 flex-shrink-0 pointer-events-none ${clockOnly ? "invisible" : ""}`}>
                <div className="relative w-7 h-7">
                    <Image
                        src="/logo.png"
                        alt="OpenCouncil"
                        fill
                        sizes="28px"
                        style={{ objectFit: "contain" }}
                    />
                </div>
                <span className="text-sm text-muted-foreground">OpenCouncil</span>
            </div>
        </div>
    );
}

function NavClickZone({
    side,
    onClick,
    enabled,
}: {
    side: "left" | "right";
    onClick: () => void;
    enabled: boolean;
}) {
    const t = useTranslations("presentation");
    const Chevron = side === "left" ? ChevronLeft : ChevronRight;
    const cursor = enabled
        ? side === "left" ? "cursor-w-resize" : "cursor-e-resize"
        : "cursor-default";
    const position = side === "left" ? "left-0" : "right-0";
    const chevronPosition = side === "left" ? "left-6" : "right-6";
    return (
        <button
            type="button"
            aria-label={side === "left" ? t("previousSlide") : t("nextSlide")}
            onClick={onClick}
            disabled={!enabled}
            className={`absolute inset-y-0 ${position} w-1/2 z-0 group ${cursor}`}
        >
            {enabled && (
                <Chevron
                    className={`absolute ${chevronPosition} top-1/2 -translate-y-1/2 w-16 h-16 opacity-20 group-hover:opacity-60 transition-opacity pointer-events-none`}
                    strokeWidth={1.5}
                />
            )}
        </button>
    );
}
