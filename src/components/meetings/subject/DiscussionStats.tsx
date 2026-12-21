import { useLocale, useTranslations } from "next-intl";
import { getLocalizedName } from "@/lib/formatters/name";
import type { Statistics } from "@/lib/statistics";
import { cn } from "@/lib/utils";

/** The parties that spoke, the one that held the floor longest first. */
function partiesByTime(statistics: Statistics) {
    return [...(statistics.parties ?? [])].sort((a, b) => b.speakingSeconds - a.speakingSeconds);
}

/**
 * The discussion as one band: each party's share of the speaking time in its own
 * colour. What no party accounts for (a citizen, a service director) stays the
 * band's ground. The band repeats what DiscussionStats lists in text, so it is
 * hidden from a screen reader.
 */
export function DiscussionBand({ statistics, className }: { statistics: Statistics; className?: string }) {
    return (
        <div className={cn("flex h-2 w-full gap-px overflow-hidden bg-muted", className)} aria-hidden>
            {partiesByTime(statistics).map(party => (
                <span
                    key={party.item.id}
                    className="h-full"
                    style={{
                        width: `${(party.speakingSeconds / statistics.speakingSeconds) * 100}%`,
                        backgroundColor: party.item.colorHex,
                    }}
                />
            ))}
        </div>
    );
}

/**
 * The discussion at a glance: how long it was and who held the floor. A party's
 * name wraps instead of being cut, because the long ones differ only at the end.
 */
export function DiscussionStats({ statistics }: { statistics: Statistics }) {
    const t = useTranslations("Subject");
    const locale = useLocale();
    const parties = partiesByTime(statistics);
    const speakerCount = statistics.people?.length ?? 0;
    const otherSeconds = statistics.speakingSeconds - parties.reduce((sum, party) => sum + party.speakingSeconds, 0);
    const rows = [
        ...parties.map(party => ({
            key: party.item.id,
            name: getLocalizedName(party.item, locale),
            color: party.item.colorHex,
            seconds: party.speakingSeconds,
        })),
        // Without this row the minutes do not add up to the total above them. Under a
        // minute it is noise, unless no party spoke and the list would be empty.
        ...(otherSeconds >= 60 || parties.length === 0 ? [{ key: 'other', name: t("otherSpeakers"), color: 'hsl(var(--border))', seconds: otherSeconds }] : []),
    ];

    return (
        <div>
            <div className="flex items-baseline justify-between gap-3">
                <span className="text-xl leading-none">
                    {t("minutesCount", { count: Math.round(statistics.speakingSeconds / 60) })}
                </span>
                {speakerCount > 0 && (
                    <span className="text-xs text-muted-foreground">{t("speakers", { count: speakerCount })}</span>
                )}
            </div>
            <DiscussionBand statistics={statistics} className="mt-3 rounded-full" />
            <ul className="mt-3 space-y-1.5">
                {rows.map(row => (
                    <li key={row.key} className="flex items-baseline gap-2 text-[13px] leading-snug">
                        <span
                            className="h-2 w-2 shrink-0 -translate-y-px rounded-full"
                            style={{ backgroundColor: row.color }}
                            aria-hidden
                        />
                        <span className="min-w-0 flex-1">{row.name}</span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                            {row.seconds < 60 ? "<1" : Math.round(row.seconds / 60)}′
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
