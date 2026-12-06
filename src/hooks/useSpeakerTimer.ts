"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULT_COUNTDOWN_MINUTES, readSpeakerTimer } from "@/lib/speakerTimer";

export interface SpeakerTimerState {
    seconds: number;
    warning: boolean;
    running: boolean;
    hasStarted: boolean;
    /** Minutes of the selected countdown, or null when the clock counts up. */
    countdownMinutes: number | null;
    toggle: () => void;
    startCountdown: (minutes: number) => void;
    startCountUp: () => void;
    reset: () => void;
}

/**
 * State of the presentation speaker timer. The presentation owns it, so the
 * clock keeps running when the view switches between the slide and the
 * clock-only screen. `reset` keeps the selected countdown, so "Start" on the
 * next speaker reuses it.
 */
export function useSpeakerTimer(): SpeakerTimerState {
    const [countdownMinutes, setCountdownMinutes] = useState<number | null>(DEFAULT_COUNTDOWN_MINUTES);
    const [startedAt, setStartedAt] = useState<number | null>(null);
    const [pausedElapsed, setPausedElapsed] = useState(0);
    const [running, setRunning] = useState(false);
    const [elapsed, setElapsed] = useState(0);

    useEffect(() => {
        if (!running || startedAt === null) return;
        const update = () => {
            const next = pausedElapsed + Math.floor((Date.now() - startedAt) / 1000);
            setElapsed((prev) => (prev === next ? prev : next));
        };
        update();
        const interval = setInterval(update, 250);
        return () => clearInterval(interval);
    }, [running, startedAt, pausedElapsed]);

    const hasStarted = startedAt !== null;

    const toggle = useCallback(() => {
        if (running && startedAt !== null) {
            setPausedElapsed(pausedElapsed + Math.floor((Date.now() - startedAt) / 1000));
            setRunning(false);
            return;
        }
        setStartedAt(Date.now());
        setRunning(true);
    }, [running, startedAt, pausedElapsed]);

    const restart = useCallback((minutes: number | null) => {
        setCountdownMinutes(minutes);
        setPausedElapsed(0);
        setElapsed(0);
        setStartedAt(Date.now());
        setRunning(true);
    }, []);

    const startCountdown = useCallback((minutes: number) => restart(minutes), [restart]);
    const startCountUp = useCallback(() => restart(null), [restart]);

    const reset = useCallback(() => {
        setStartedAt(null);
        setPausedElapsed(0);
        setRunning(false);
        setElapsed(0);
    }, []);

    const reading = readSpeakerTimer(elapsed, countdownMinutes === null ? null : countdownMinutes * 60);

    return {
        seconds: reading.seconds,
        warning: reading.warning,
        running,
        hasStarted,
        countdownMinutes,
        toggle,
        startCountdown,
        startCountUp,
        reset,
    };
}
