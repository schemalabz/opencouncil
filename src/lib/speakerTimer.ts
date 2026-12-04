/**
 * Countdown presets of the presentation speaker timer, in minutes. They follow
 * the speaking times that council operating regulations set (Ν. 5314/2026
 * art. 129 §9 leaves the limits to each council's regulation).
 */
export const COUNTDOWN_PRESETS_MINUTES = [1, 2, 3, 4, 5] as const;

export const DEFAULT_COUNTDOWN_MINUTES = 3;

/**
 * The preset that a digit key starts, from the key's position (`KeyboardEvent.code`),
 * so the top row and the numeric keypad both work. Null for any other key.
 */
export function presetForKeyCode(code: string): number | null {
    const match = /^(?:Digit|Numpad)(\d)$/.exec(code);
    if (!match) return null;
    const minutes = Number(match[1]);
    return (COUNTDOWN_PRESETS_MINUTES as readonly number[]).includes(minutes) ? minutes : null;
}

const COUNTDOWN_WARNING_SECONDS = 30;

export interface SpeakerTimerReading {
    /** Seconds to show on the clock. */
    seconds: number;
    /** True in the last seconds of a countdown, and after it ends. */
    warning: boolean;
}

/**
 * What the clock shows after `elapsed` seconds of speaking time.
 *
 * A countdown shows the remaining time, 00:00 included. Once it reaches zero
 * the clock keeps running and shows the total speaking time instead (a 3'
 * countdown continues 03:00 → 03:01 → …). The `- 1` makes the first tick after
 * 00:00 show the countdown duration itself rather than skip it.
 * Without a countdown (`countdownFrom` null) the clock counts up.
 */
export function readSpeakerTimer(elapsed: number, countdownFrom: number | null): SpeakerTimerReading {
    if (countdownFrom === null) return { seconds: elapsed, warning: false };
    return {
        seconds: elapsed <= countdownFrom ? countdownFrom - elapsed : elapsed - 1,
        warning: elapsed >= countdownFrom - COUNTDOWN_WARNING_SECONDS,
    };
}
