/** Same UTC instant one calendar year ago, clamping February 29 to February 28. */
export function retentionCutoff(now: Date): Date {
    const cutoff = new Date(now);
    cutoff.setUTCFullYear(now.getUTCFullYear() - 1);
    if (cutoff.getUTCMonth() !== now.getUTCMonth()) cutoff.setUTCDate(0);
    return cutoff;
}

// A meeting can cross the cutoff between scheduled cleanup runs.
export function playbackForMeeting(
    meeting: { dateTime: Date | string; muxPlaybackId: string | null },
    now = new Date(),
) {
    return new Date(meeting.dateTime) < retentionCutoff(now) ? null : meeting.muxPlaybackId;
}
