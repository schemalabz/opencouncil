"use client";

import { useTranslations } from "next-intl";
import { Pause, Play, RotateCcw, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SpeakerTimerState } from "@/hooks/useSpeakerTimer";
import { formatMinutesSeconds } from "@/lib/formatters/time";
import { COUNTDOWN_PRESETS_MINUTES } from "@/lib/speakerTimer";
import { cn } from "@/lib/utils";
import KeyHint from "./KeyHint";

interface SpeakerTimerProps {
    timer: SpeakerTimerState;
    /** "clock" fills the screen with the digits, for the clock-only view. */
    variant?: "slide" | "clock";
}

/**
 * The president runs the timer during a meeting, often with a touchpad and
 * little time to aim, so every control is a large target and the main action
 * (start / pause) stands out. The digits must be readable across the room.
 */
export default function SpeakerTimer({ timer, variant = "slide" }: SpeakerTimerProps) {
    const t = useTranslations("presentation.timer");
    const { running, hasStarted, countdownMinutes } = timer;
    const isClock = variant === "clock";
    const mainLabel = running ? t("pause") : hasStarted ? t("resume") : t("start");

    const buttonSize = isClock ? "h-16 text-xl" : "h-12 text-base";
    const squareSize = isClock ? "h-16 w-16 text-xl" : "h-12 w-12 text-base";
    const iconSize = isClock ? "w-6 h-6" : "w-5 h-5";
    const selected = "bg-foreground text-background hover:bg-foreground/90 hover:text-background border-foreground";

    const digits = (
        <button
            type="button"
            onClick={timer.toggle}
            className={cn(
                "font-mono tabular-nums font-bold leading-none tracking-tight hover:opacity-80 active:opacity-70 transition-colors cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-lg text-center",
                // "00:00" is about 3em wide: 31vw keeps it inside the screen width,
                // and the vh bound leaves room for the controls below it.
                isClock ? "text-[min(31vw,60vh)]" : "text-[min(20vh,13vw)] px-4",
                timer.warning && "text-red-600",
            )}
            aria-label={mainLabel}
        >
            {formatMinutesSeconds(timer.seconds)}
        </button>
    );

    const startPause = (
        <Button
            onClick={timer.toggle}
            aria-keyshortcuts="Space"
            className={cn(buttonSize, "px-6 justify-center font-semibold", isClock ? "min-w-52" : "min-w-40")}
        >
            {running ? <Pause className={cn(iconSize, "mr-2 shrink-0")} /> : <Play className={cn(iconSize, "mr-2 shrink-0")} />}
            {mainLabel}
            <KeyHint>Space</KeyHint>
        </Button>
    );

    const reset = (
        <Button
            variant="outline"
            onClick={timer.reset}
            disabled={!hasStarted}
            aria-keyshortcuts="R"
            className={cn(buttonSize, "px-5", isClock ? "min-w-52" : "min-w-40")}
        >
            <RotateCcw className={cn(iconSize, "mr-2 shrink-0")} />
            {t("reset")}
            <KeyHint>R</KeyHint>
        </Button>
    );

    const presets = (
        <div className="flex items-center gap-2">
            {COUNTDOWN_PRESETS_MINUTES.map((minutes) => (
                <Button
                    key={minutes}
                    variant="outline"
                    onClick={() => timer.startCountdown(minutes)}
                    className={cn(squareSize, "px-0 tabular-nums font-semibold", countdownMinutes === minutes && selected)}
                    aria-label={t("countdown", { minutes })}
                    aria-pressed={countdownMinutes === minutes}
                    aria-keyshortcuts={String(minutes)}
                >
                    {minutes}&apos;
                </Button>
            ))}
            <Button
                variant="ghost"
                onClick={timer.startCountUp}
                aria-label={t("countUp")}
                title={t("countUp")}
                aria-pressed={countdownMinutes === null}
                className={cn(squareSize, "px-0", countdownMinutes === null ? selected : "text-muted-foreground/50")}
            >
                <Timer className={iconSize} />
            </Button>
        </div>
    );

    if (isClock) {
        return (
            <div className="flex flex-col items-center gap-[3vh] w-full">
                {digits}
                <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3">
                    <div className="flex gap-3">
                        {startPause}
                        {reset}
                    </div>
                    {presets}
                </div>
            </div>
        );
    }

    return (
        <div className="flex items-center gap-[3vw]">
            {/* wraps onto two lines rather than a hard <br />, so the label works
                in every locale ("Χρόνος Ομιλητή", "Време говорника", …) */}
            <div className="text-[1.8vh] uppercase tracking-widest text-muted-foreground max-w-[12ch] text-center leading-tight">
                {t("label")}
            </div>
            {digits}
            <div className="flex flex-col gap-3">
                <div className="flex gap-3">
                    {startPause}
                    {reset}
                </div>
                {presets}
            </div>
        </div>
    );
}
