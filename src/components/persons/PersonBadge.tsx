import { memo, useState, useRef, useEffect, useMemo, useId } from 'react';
import { useTranslations } from 'next-intl';
import { SpeakerTag } from "@prisma/client";
import { ImageOrInitials } from "../ImageOrInitials";
import { cn, filterActiveRoles, getPartyFromRoles, relevanceScore } from "@/lib/utils";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandGroup, CommandItem, CommandSeparator } from "@/components/ui/command";
import { AlertTriangle, AudioLines, Check, CheckCheck, FileText, Lightbulb, ScrollText, X, Edit2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "../ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PersonWithRelations } from '@/lib/db/people';
import { RoleDisplay } from './RoleDisplay';
import { formatSurnameFirst } from '@/lib/formatters/name';
import { useLocalizeText } from '@/hooks/useLocalizeText';
import type { SpeakerEdit, SpeakerAssignmentScope } from '@/lib/db/speakerTags';
import type { SpeakerSuggestion, SpeakerSuggestionSource } from '@/lib/speakerIdentifications';
import { UnverifiedSpeakerLabel } from './UnverifiedSpeakerLabel';
import type { RoleTitleCity } from '@/lib/utils/roles';

interface PersonDisplayProps {
    roleCity: RoleTitleCity | undefined;
    person?: PersonWithRelations;
    speakerTag?: SpeakerTag;
    label?: string;
    segmentCount?: number;
    short?: boolean;
    className?: string;
    preferFullName?: boolean;
    size?: 'sm' | 'md' | 'lg' | 'xl';
    editable?: boolean;
    onClick?: () => void;
    nonInteractive?: boolean;
    /** Resolve the party color as of this date (e.g. the meeting date) instead of today. */
    date?: Date;
    /** A line under the name and roles, aligned with them. */
    caption?: React.ReactNode;
    /** Label the name as unverified: the AI assigned it and nobody checked it yet. See speakerIsUnverified. */
    unverified?: boolean;
}

/** Someone the speaker identifications suggest, and why (the reason arrives localized). */
export type SpeakerPickerSuggestion = ({ person: PersonWithRelations; label?: never } | { person?: never; label: string }) & Pick<SpeakerSuggestion, 'source'> & {
    reason: string;
    /** The transcript line(s) the name rests on, quoted as the task gave them, so a reviewer can check the name. */
    evidence?: SpeakerSuggestion['evidence'];
};

const SUGGESTION_ICONS: Record<SpeakerSuggestionSource, typeof AudioLines> = { voiceprint: AudioLines, transcript: FileText, minutes: ScrollText, both: CheckCheck };

/** A selected value no picker item carries: cmdk selects the first item only while the value is empty. */
const NO_PRESELECTION = 'no-preselection';

// A simpler version of PersonBadge used in search results
function PersonDisplay({ roleCity, person, speakerTag, label, segmentCount, short = false, preferFullName = false, size = 'md', editable = false, onClick, nonInteractive = false, date, caption, unverified = false }: PersonDisplayProps) {
    const localize = useLocalizeText();
    const t = useTranslations('transcript.speakerPicker');
    const activeRoles = person ? filterActiveRoles(person.roles) : [];
    const party = person ? getPartyFromRoles(person.roles, date) : null;
    const partyColor = party?.colorHex || 'gray';
    const displayLabel = label ?? speakerTag?.label;

    const imageSizes = {
        sm: 40,
        md: 48,
        lg: 64,
        xl: 96
    };

    const imageSize = imageSizes[size];

    const nameTextSize = size === 'lg' || size === 'xl' ? 'text-lg' : 'text-base';
    const roleTextSize = size === 'sm' ? 'text-xs' : 'text-sm';

    return (
        <div className="flex items-center gap-3 w-full min-w-0">
            <div
                className={cn(
                    "relative shrink-0",
                    size === 'sm' && "w-8 h-8 sm:w-10 sm:h-10",
                    size === 'md' && "w-10 h-10 sm:w-12 sm:h-12",
                    size === 'lg' && "w-12 h-12 sm:w-16 sm:h-16",
                    size === 'xl' && "w-16 h-16 sm:w-24 sm:h-24",
                    !editable && !nonInteractive && "cursor-pointer"
                )}
                onClick={nonInteractive ? undefined : onClick}
                role={nonInteractive ? undefined : "button"}
                tabIndex={nonInteractive ? undefined : 0}
                onKeyPress={nonInteractive ? undefined : (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        onClick?.();
                    }
                }}
            >
                <div
                    className={cn(
                        "absolute inset-0 rounded-full opacity-20",
                        party && `bg-[${partyColor}]`
                    )}
                />
                <ImageOrInitials
                    imageUrl={person?.image || null}
                    name={person?.name}
                    width={imageSize}
                    height={imageSize}
                    color={partyColor}
                />
            </div>
            {!short && (
                <div className="flex flex-col justify-center min-w-0 flex-1">
                    {/* The label sits outside the truncated name, so a long name on a phone cannot hide it. */}
                    <div className="flex min-w-0 items-center gap-2">
                        <div className={cn("min-w-0 font-medium text-foreground truncate sm:whitespace-normal sm:break-words", nameTextSize, size === 'sm' && "text-sm sm:text-base")}>
                            {person ? (
                                localize(preferFullName ? person.name : formatSurnameFirst(person.name))
                            ) : (
                                displayLabel && localize(displayLabel)
                            )}
                            {editable && segmentCount !== undefined && (
                                <span className="hidden sm:inline ml-2 text-muted-foreground font-normal">
                                    ({t('segmentCount', { count: segmentCount })})
                                </span>
                            )}
                        </div>
                        {unverified && <UnverifiedSpeakerLabel />}
                    </div>

                    {/* Display roles using RoleDisplay component */}
                    <div className="mt-0.5 sm:mt-1.5">
                        {roleCity && <RoleDisplay
                            roles={activeRoles}
                            roleCity={roleCity}
                            size={size === 'sm' ? 'sm' : 'md'}
                            layout="compact"
                            showIcons={false}
                            borderless={true}
                            className={cn(roleTextSize, "text-[10px] sm:text-xs")}
                        />}
                    </div>
                    {caption && <div className="mt-1 text-xs text-muted-foreground">{caption}</div>}
                </div>
            )}
        </div>
    );
}

function SegmentScopeFooter({ segmentCount, onlyThisSegment, onOnlyThisSegmentChange }: {
    segmentCount: number;
    onlyThisSegment: boolean;
    onOnlyThisSegmentChange: (value: boolean) => void;
}) {
    const t = useTranslations('transcript.speakerPicker');
    const checkboxId = useId();

    return (
        <div className="flex flex-col gap-1 border-t bg-muted/40 px-3 py-2.5">
            <div className="flex items-center gap-2">
                <Checkbox
                    id={checkboxId}
                    aria-describedby={`${checkboxId}-hint`}
                    checked={onlyThisSegment}
                    onCheckedChange={(checked) => onOnlyThisSegmentChange(checked === true)}
                />
                <label htmlFor={checkboxId} className="cursor-pointer text-sm font-medium leading-none">
                    {t('onlyThisSegment')}
                </label>
            </div>
            <p id={`${checkboxId}-hint`} className="pl-6 text-xs text-muted-foreground">
                {t('onlyThisSegmentHint', { others: segmentCount - 1 })}
            </p>
        </div>
    );
}

/** Shared by the full speaker badge and the collapsed transcript header. */
export function SpeakerSuggestionIndicator({ warning, suggestionAvailable }: { warning?: string; suggestionAvailable?: boolean }) {
    const t = useTranslations('transcript.speakerPicker');
    if (!warning && !suggestionAvailable) return null;
    const Icon = warning ? AlertTriangle : Lightbulb;
    const text = warning ?? t('suggestion');
    return (
        <span title={warning ?? t('suggestionHint')} className={cn(
            "shrink-0 ml-auto flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
            warning ? "border-amber-300 bg-amber-50 text-amber-800" : "border-border bg-muted/50 text-muted-foreground",
        )}>
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="max-w-28 truncate">{text}</span>
        </span>
    );
}

/**
 * The city of the roles that the badge names. A short badge shows a picture
 * only, so it is the one badge that needs no city.
 */
type BadgeRoleCity = { short: true; roleCity?: undefined } | { short?: false; roleCity: RoleTitleCity };

type PersonBadgeProps = Omit<PersonDisplayProps, 'roleCity' | 'short'> & BadgeRoleCity & {
    withBorder?: boolean;
    isSelected?: boolean;
    /** Applies the picked person or label. The picker offers the `thisSegment` scope when the tag has 2 or more segments. */
    onAssign?: (assignment: SpeakerEdit, scope: SpeakerAssignmentScope) => void;
    availablePeople?: PersonWithRelations[];
    /** Person or visitor-label suggestions, ahead of the full list. */
    suggestions?: SpeakerPickerSuggestion[];
    suggestionsHeading?: string;
    /** Heads the full list, so it reads apart from the suggestions above it. */
    allPeopleHeading?: string;
    /** When set, an editor sees this as an amber label on the badge (already localized, a few words). */
    warning?: string;
    /** An unresolved alternative is available in the picker. Editing mode only. */
    suggestionAvailable?: boolean;
    /** The label that the "unknown speaker" action gives. The action shows only when it is set. */
    nextUnknownLabel?: string;
    variant?: 'default' | 'inline';
    /** When true, the badge does not navigate or behave like a button (useful on the person's own page). */
    disableNavigation?: boolean;
}

// Memoized: a long meeting renders one badge per speaker segment, and the
// segment header passes stable props, so a transcript-wide re-render skips
// every badge whose speaker did not change.
const PersonBadge = memo(function PersonBadge({
    roleCity,
    person,
    speakerTag,
    segmentCount,
    short = false,
    className,
    withBorder,
    isSelected = false,
    editable = false,
    onAssign,
    availablePeople,
    suggestions,
    suggestionsHeading,
    allPeopleHeading,
    warning,
    suggestionAvailable,
    nextUnknownLabel,
    preferFullName = false,
    size = 'md',
    variant = 'default',
    disableNavigation = false,
    date,
    unverified = false,
}: PersonBadgeProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [editMode, setEditMode] = useState(false);
    const [onlyThisSegment, setOnlyThisSegment] = useState(false);
    const localize = useLocalizeText();
    const t = useTranslations('transcript.speakerPicker');
    const router = useRouter();
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (listRef.current) {
            listRef.current.scrollTop = 0;
        }
    }, [searchQuery, isOpen]);

    // Rank and filter people by relevance to the typed query — prefix and
    // word-start matches outrank plain substrings, with Greek accents/case
    // normalized (see issue #305). We drive ranking here and disable the
    // Command's own filtering (`shouldFilter={false}`) so the static fallback
    // actions (unknown speaker, set label, remove) always stay visible; cmdk
    // would otherwise score them zero and hide them while typing.
    const rankedPeople = useMemo(() => {
        const people = availablePeople ?? [];
        const query = searchQuery.trim();
        if (!query) return people;
        return people
            .map((p) => ({
                person: p,
                score: relevanceScore(
                    [p.name, p.name_short, p.name_en, p.name_short_en].filter(Boolean).join(' '),
                    query
                ),
            }))
            .filter(({ score }) => score > 0)
            .sort((a, b) => b.score - a.score)
            .map(({ person }) => person);
    }, [availablePeople, searchQuery]);

    // Suggestions lead the list, so a single one is what Enter picks. They step
    // aside while the reviewer searches for someone else.
    const shownSuggestions = searchQuery ? [] : suggestions ?? [];
    const hasSuggestions = shownSuggestions.length > 0;
    // Several suggestions name different people, and the reviewer is there to
    // decide between them: the picker then opens with nothing selected, so
    // Enter assigns nobody until the reviewer moves to an item.
    const suggestionsDiffer = (suggestions?.length ?? 0) > 1;

    // The scope choice lasts for one opening of the picker, so the common case
    // (change every segment of the tag) never needs an extra step.
    const handleOpenChange = (open: boolean) => {
        setIsOpen(open);
        if (!open) setOnlyThisSegment(false);
    };

    const canScopeToSegment = (segmentCount ?? 0) > 1;

    const applyAssignment = (personId: string | null, label?: string) => {
        onAssign?.({ personId, label }, canScopeToSegment && onlyThisSegment ? 'thisSegment' : 'allSegments');
        handleOpenChange(false);
    };

    const handleSetLabel = (label: string) => applyAssignment(null, label);

    const handlePersonClick = () => {
        if (editable) {
            handleOpenChange(!isOpen);
        } else if (person && !disableNavigation) {
            router.push(`/${person.cityId}/people/${person.id}`);
        }
    };

    // Inline variant - minimal display with just party dot and name
    if (variant === 'inline') {
        const party = person ? getPartyFromRoles(person.roles, date) : null;
        return (
            <div className={cn("flex items-center gap-2.5 min-w-0", className)}>
                {party && (
                    <div
                        className="w-2 h-2 rounded-full shrink-0"
                        aria-hidden="true"
                        style={{ backgroundColor: party.colorHex }}
                    />
                )}
                <span className="text-sm font-medium truncate">
                    {person ? (
                        localize(preferFullName ? person.name : formatSurnameFirst(person.name))
                    ) : (
                        speakerTag?.label && localize(speakerTag.label)
                    )}
                </span>
                {unverified && <UnverifiedSpeakerLabel />}
            </div>
        );
    }

    const isInteractive = editable || !disableNavigation;
    const badge = (
        <div
            className={cn(
                "relative flex items-center gap-2 rounded-lg p-1.5 sm:p-2 min-w-0",
                withBorder && "border",
                isSelected && "bg-accent",
                editable && "cursor-pointer hover:bg-accent/50",
                !editable && !disableNavigation && "cursor-pointer hover:bg-accent/20",
                className
            )}
            onClick={isInteractive ? handlePersonClick : undefined}
            role={isInteractive ? "button" : undefined}
            tabIndex={isInteractive ? 0 : undefined}
            onKeyPress={isInteractive ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    handlePersonClick();
                }
            } : undefined}
        >
            <PersonDisplay
                roleCity={roleCity}
                person={person}
                speakerTag={speakerTag}
                segmentCount={segmentCount}
                short={short}
                preferFullName={preferFullName}
                size={size}
                editable={editable}
                nonInteractive={disableNavigation && !editable}
                date={date}
                unverified={unverified}
            />
            {editable && <SpeakerSuggestionIndicator warning={warning} suggestionAvailable={suggestionAvailable} />}
            {editable && (
                <Button
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0 h-6 w-6 sm:h-8 sm:w-8", !warning && !suggestionAvailable && "ml-auto")}
                    onClick={(e) => {
                        e.stopPropagation();
                        handleOpenChange(!isOpen);
                    }}
                >
                    <Edit2 className="h-3 w-3 sm:h-4 sm:w-4" />
                </Button>
            )}
        </div>
    );

    if (editable && availablePeople) {
        return (
            <Popover open={isOpen} onOpenChange={handleOpenChange}>
                <PopoverTrigger asChild>
                    {badge}
                </PopoverTrigger>
                {/* Mounted only while open: the list and its positioning are the
                    expensive part, and a long meeting has hundreds of badges. */}
                {isOpen && (
                    <PopoverContent className="w-80 p-0" align="start">
                        {/* Keyed: cmdk reads defaultValue once, and the suggestions can arrive
                            while the picker is open. It then starts afresh, with nothing selected. */}
                        <Command
                            key={suggestionsDiffer ? 'suggestions-differ' : 'default'}
                            shouldFilter={false}
                            defaultValue={suggestionsDiffer ? NO_PRESELECTION : undefined}
                        >
                            <CommandInput
                                autoFocus
                                placeholder={t('searchPlaceholder')}
                                value={searchQuery}
                                onValueChange={setSearchQuery}
                            />
                            <CommandList ref={listRef}>
                                {/* cmdk's own filtering is disabled (shouldFilter=false);
                                    we rank people and gate visibility here. While the user
                                    is searching we show the ranked matches plus the "set
                                    label" fallback; the quick actions (unknown speaker,
                                    remove) show only when not searching. This keeps the top
                                    match highlighted for Enter and stops a zero filter score
                                    from hiding the fallback actions (the bug this fixes). */}
                                {hasSuggestions && (
                                    <>
                                        <CommandGroup heading={suggestionsHeading}>
                                            {shownSuggestions.map(({ person: suggested, label, source, reason, evidence }) => {
                                                const SourceIcon = SUGGESTION_ICONS[source];
                                                return (
                                                    <CommandItem
                                                        key={suggested ? `person-${suggested.id}` : `label-${label}`}
                                                        value={suggested ? `suggestion-${suggested.id}` : `suggestion-label-${label}`}
                                                        onSelect={() => suggested ? applyAssignment(suggested.id) : handleSetLabel(label)}
                                                        className="flex items-center gap-2"
                                                    >
                                                        <Check
                                                            className={cn(
                                                                "shrink-0 h-4 w-4",
                                                                (suggested ? person?.id === suggested.id : !person && speakerTag?.label === label) ? "opacity-100" : "opacity-0"
                                                            )}
                                                        />
                                                        <PersonDisplay
                                                            roleCity={roleCity}
                                                            person={suggested}
                                                            label={label}
                                                            nonInteractive
                                                            size="sm"
                                                            date={date}
                                                            caption={
                                                                <>
                                                                    <span className="flex items-center gap-1.5">
                                                                        <SourceIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                                                        {reason}
                                                                    </span>
                                                                    {/* The line the transcript name rests on: what a reviewer checks it against. */}
                                                                    {evidence && (
                                                                        <q className="mt-1 block whitespace-normal break-words italic">{evidence}</q>
                                                                    )}
                                                                    {!suggested && <span className="mt-1 block font-medium text-foreground">{t('useSuggestedLabel')}</span>}
                                                                </>
                                                            }
                                                        />
                                                    </CommandItem>
                                                );
                                            })}
                                        </CommandGroup>
                                        <CommandSeparator />
                                    </>
                                )}
                                {!searchQuery && nextUnknownLabel && (
                                    <CommandGroup>
                                        <CommandItem
                                            onSelect={() => handleSetLabel(nextUnknownLabel)}
                                            className="flex items-center gap-2"
                                        >
                                            <div className="w-10 h-10 relative shrink-0 flex items-center justify-center bg-muted rounded-full">
                                                <span className="text-xs font-medium">?</span>
                                            </div>
                                            <span className="font-medium">{nextUnknownLabel}</span>
                                        </CommandItem>
                                    </CommandGroup>
                                )}
                                {rankedPeople.length > 0 && (
                                    <CommandGroup heading={hasSuggestions ? allPeopleHeading : undefined}>
                                        {rankedPeople.map((p) => (
                                            <CommandItem
                                                key={p.id}
                                                value={p.id}
                                                onSelect={() => applyAssignment(p.id)}
                                                className="flex items-center gap-2"
                                            >
                                                <Check
                                                    className={cn(
                                                        "shrink-0 h-4 w-4",
                                                        person?.id === p.id ? "opacity-100" : "opacity-0"
                                                    )}
                                                />
                                                <PersonDisplay
                                                    roleCity={roleCity}
                                                    person={p}
                                                    size="sm"
                                                    date={date}
                                                />
                                            </CommandItem>
                                        ))}
                                    </CommandGroup>
                                )}
                                {searchQuery && (
                                    <CommandGroup>
                                        <CommandItem
                                            onSelect={() => handleSetLabel(searchQuery)}
                                        >
                                            <Edit2 className="mr-2 h-4 w-4" />
                                            {t('setLabel', { label: searchQuery })}
                                        </CommandItem>
                                    </CommandGroup>
                                )}
                                {person && !searchQuery && (
                                    <CommandGroup>
                                        <CommandItem
                                            onSelect={() => applyAssignment(null)}
                                            className="text-destructive"
                                        >
                                            <X className="mr-2 h-4 w-4" />
                                            {t('removePerson')}
                                        </CommandItem>
                                    </CommandGroup>
                                )}
                            </CommandList>
                        </Command>
                        {canScopeToSegment && (
                            <SegmentScopeFooter
                                segmentCount={segmentCount ?? 0}
                                onlyThisSegment={onlyThisSegment}
                                onOnlyThisSegmentChange={setOnlyThisSegment}
                            />
                        )}
                    </PopoverContent>
                )}
            </Popover>
        );
    }

    return badge;
});

export { PersonBadge };
