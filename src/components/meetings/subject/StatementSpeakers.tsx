"use client";

import { useLocale, useTranslations } from "next-intl";
import { ImageOrInitials } from "@/components/ImageOrInitials";
import { UnverifiedSpeakerLabel } from "@/components/persons/UnverifiedSpeakerLabel";
import { captureEvent } from "@/lib/analytics/capture";
import type { SpeakerContribution } from "@/lib/apiTypes";
import type { PersonWithRelations } from "@/lib/db/people";
import { getLocalizedName, getSurname } from "@/lib/formatters/name";
import { getPartyFromRoles } from "@/lib/utils";

/** With fewer speakers than this, the statements themselves are the shorter list. */
const MIN_SPEAKERS = 4;

/**
 * Who spoke, as a row of faces over the statements. Each face goes to the
 * person's statement: a long debate has more than thirty of them, and the reader
 * often looks for one. The row scrolls sideways on a phone and wraps on a wide screen.
 */
export function StatementSpeakers({ contributions, getPerson, subjectId, cityId, meetingId, speakerUnverified }: {
    contributions: (SpeakerContribution & { id: string })[];
    getPerson: (personId: string) => PersonWithRelations | undefined;
    subjectId: string;
    cityId: string;
    meetingId: string;
    /** No person has checked the speakers of this meeting yet, so the names come from the AI (issue #982). */
    speakerUnverified: boolean;
}) {
    const t = useTranslations("Subject");
    const tTranscript = useTranslations("transcript");
    const locale = useLocale();
    const speakers = contributions.flatMap(contribution => {
        const person = contribution.speakerId ? getPerson(contribution.speakerId) : undefined;
        if (!person) return [];
        const name = getLocalizedName(person, locale);
        const label = speakerUnverified ? `${name} (${tTranscript("unverifiedSpeaker.label")})` : name;
        return [{ contributionId: contribution.id, person, name, label }];
    });

    if (speakers.length < MIN_SPEAKERS) return null;

    const goTo = (contributionId: string) => {
        captureEvent('subject_action', {
            action: 'jump_to_statement',
            subject_id: subjectId,
            city_id: cityId,
            meeting_id: meetingId,
        });
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        document.getElementById(`contribution-${contributionId}`)
            ?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'instant' : 'smooth' });
    };

    return (
        <div className="mt-3">
            {speakerUnverified && <UnverifiedSpeakerLabel className="mb-1.5" />}
            <ul
                aria-label={t("statementSpeakers")}
                className="-mx-3 flex gap-1 overflow-x-auto px-3 pb-1 [scrollbar-width:none] md:-mx-1.5 md:flex-wrap md:px-0"
            >
                {speakers.map(({ contributionId, person, name, label }) => (
                    <li key={contributionId} className="shrink-0">
                        <button
                            type="button"
                            onClick={() => goTo(contributionId)}
                            title={label}
                            aria-label={t("goToStatement", { name: label })}
                            className="flex w-[68px] flex-col items-center gap-1 rounded-[10px] px-1 py-1.5 transition-colors hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                            <span className="block h-11 w-11">
                                <ImageOrInitials
                                    imageUrl={person.image}
                                    name={name}
                                    color={getPartyFromRoles(person.roles)?.colorHex}
                                    width={44}
                                    height={44}
                                />
                            </span>
                            <span className="w-full truncate text-center text-[11px] text-muted-foreground">
                                {getSurname(name)}
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
}
