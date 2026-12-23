"use client";

import Image from "next/image";
import { Clock } from "lucide-react";
import { Link } from "@/i18n/routing";
import type { CityWithGeometry } from "@/lib/db/cities";
import type { Location } from "@/lib/types/onboarding";
import { cn } from "@/lib/utils";
import { authorityNounEl, toAuthorityEl } from "@/lib/utils/authority";
import { useConsultationAuthority } from "../authorityContext";
import MarkdownContent from "../MarkdownContent";
import type { RegulationData } from "../types";
import AddressSearchBar from "./AddressSearchBar";
import { cardClass, inputClass, LinkRow, OpenCouncilCredit, pageClass, primaryButtonClass, secondaryButtonClass, ViewLink } from "./ui";

export interface HomeViewProps {
    title: string;
    /** Two sentences on what is being decided; markdown, with `{REF:id}` links into the regulation. */
    intro?: string;
    regulationData: RegulationData;
    onReferenceClick: (entityId: string) => void;
    municipalityName?: string;
    cityLogoUrl?: string | null;
    cityHref: string;
    deadline: { active: boolean; label: string };
    /** Whether the regulation can answer "what changes at my address". */
    canLookUpAddress: boolean;
    cityData: CityWithGeometry | null;
    onAddress: (location: Location) => void;
    planHref?: string;
    /** The link to the full map; hidden on a computer, where the map is already beside this panel. */
    mapHref: string;
    commentsHref: string;
    commentCount: number;
    studyHref: string;
    /** The address the reader gave earlier in this visit, with the link back to its street. */
    savedAddress?: { text: string; href: string };
}

/** The first screen: what this is about, until when, and one question — where do you live? */
export default function HomeView({
    title,
    intro,
    regulationData,
    onReferenceClick,
    municipalityName,
    cityLogoUrl,
    cityHref,
    deadline,
    canLookUpAddress,
    cityData,
    onAddress,
    planHref,
    mapHref,
    commentsHref,
    commentCount,
    studyHref,
    savedAddress,
}: HomeViewProps) {
    const authorityType = useConsultationAuthority();
    return (
        <div className={cn(pageClass, "flex flex-col gap-5 px-5 pb-8 pt-8 lg:pt-6")}>
            {/* On a computer the top bar carries the municipality. */}
            <Link href={cityHref} className="flex items-center gap-3 self-start lg:hidden">
                {cityLogoUrl && <Image src={cityLogoUrl} alt="" width={36} height={36} className="h-9 w-9 rounded-full bg-white object-contain" />}
                <span className="text-[15px] leading-tight text-stone-600">
                    {municipalityName ?? authorityNounEl(authorityType, 'nominative', { capital: true, article: false })}<br />Δημόσια διαβούλευση
                </span>
            </Link>

            <div className="flex flex-col gap-3">
                <h1 className="text-3xl font-bold leading-tight tracking-tight">{title}</h1>
                {intro && (
                    <MarkdownContent
                        content={intro}
                        className="text-[17px] leading-relaxed text-stone-700"
                        referenceFormat={regulationData.referenceFormat}
                        onReferenceClick={onReferenceClick}
                        regulationData={regulationData}
                    />
                )}
                {/* On a computer the bar carries the deadline. */}
                <div className={cn(
                    "inline-flex items-center gap-2 self-start rounded-full px-3 py-1.5 text-[15px] font-semibold lg:hidden",
                    deadline.active ? "bg-[#ffedd5] text-[#7c2d12]" : "bg-stone-200 text-stone-700"
                )}>
                    <Clock className="h-4 w-4" aria-hidden="true" />
                    {deadline.label}
                </div>
            </div>

            {canLookUpAddress ? (
                <div className={cn(cardClass, "flex flex-col gap-3 p-5")}>
                    <label htmlFor="consultation-address" className="text-xl font-bold">Πού μένετε;</label>
                    {savedAddress && (
                        <ViewLink href={savedAddress.href} className="flex items-center justify-between gap-3 rounded-xl bg-[#fff7ed] px-4 py-3 text-[17px] text-[#431407] hover:bg-[#ffedd5]">
                            <span className="min-w-0 truncate"><span className="font-semibold">{savedAddress.text}</span></span>
                            <span className="shrink-0 text-[15px] font-semibold text-[#9a3412]">Ο δρόμος σας</span>
                        </ViewLink>
                    )}
                    <p className="-mt-1 text-[15px] text-stone-600">Γράψτε τη διεύθυνσή σας και διαλέξτε την από τη λίστα για να δείτε τι αλλάζει στον δρόμο σας.</p>
                    {cityData ? (
                        <AddressSearchBar variant="field" inputId="consultation-address" placeholder="Οδός και αριθμός" city={cityData} address={null} onAddress={onAddress} />
                    ) : (
                        <input id="consultation-address" disabled placeholder="Φόρτωση…" className={cn(inputClass, "bg-stone-50")} />
                    )}
                </div>
            ) : (
                <ViewLink href={mapHref} className={cn(secondaryButtonClass, "lg:hidden")}>Δείτε τον χάρτη</ViewLink>
            )}

            {/* The direct way in, for a reader who skips the address: every part of the plan has its own comment button. */}
            {deadline.active && (
                <ViewLink href={planHref ?? mapHref} className={primaryButtonClass}>Σχολιάστε το σχέδιο</ViewLink>
            )}

            {/* On a computer the bar carries these links. */}
            <nav aria-label="Η διαβούλευση" className={cn(cardClass, "overflow-hidden lg:hidden")}>
                {planHref && <LinkRow href={planHref}>Το σχέδιο σε 2 λεπτά</LinkRow>}
                {canLookUpAddress && <LinkRow href={mapHref}>Ο χάρτης, δρόμο προς δρόμο</LinkRow>}
                <LinkRow href={commentsHref} badge={commentCount > 0 ? <span className="text-[15px]">{commentCount}</span> : undefined}>
                    Τι λένε οι άλλοι πολίτες
                </LinkRow>
                <LinkRow href={studyHref}>Ολόκληρη η μελέτη</LinkRow>
            </nav>

            <p className="px-1 text-[15px] leading-relaxed text-stone-600">
                Τα σχόλια φτάνουν {toAuthorityEl(authorityType, { capital: true })} με το όνομά σας και δημοσιεύονται εδώ.
            </p>
            <OpenCouncilCredit />
        </div>
    );
}
