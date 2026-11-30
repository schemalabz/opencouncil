"use client";

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDeleteDialog } from '@/components/ui/confirm-delete-dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { namedVoteGroups, type NamedVoteEntry, type TableVoter } from '@/lib/decisionsTable/namedVotes';
import { entryResult, hasRecordedVote } from '@/lib/utils/decisionResult';
import { calculateVoteResult } from '@/lib/utils/votes';
import { QuietButton } from '@/components/meetings/decisions/controls';
import { clearItemEntry, saveItemEntry, type MeetingEntryResult } from '@/lib/actions/meetingEntry';
import { ENTERED_VOTES, type EnteredVote, type EntryPick } from '@/lib/zod-schemas/meetingEntry';
import { expandPicks, votersAt } from '@/lib/decisions/entryPicks';
import { ENTRY_OUTCOMES, presentMembersOf, type EnteredAt, type EntryMember, type EntryOutcome, type SavedItemEntry } from './picks';

export interface EntryParty { id: string; name: string; colorHex: string }

/** Runs a Server Action and turns a thrown error (a lost session, a server fault) into the same refusal a code gives. */
export async function callEntryAction<T>(action: () => Promise<MeetingEntryResult<T>>): Promise<MeetingEntryResult<T> | null> {
    try {
        return await action();
    } catch {
        return null;
    }
}

/** On a unanimous item nobody voted against: a member named there voted λευκό, παρών or abstained. */
const VOTES_WITHOUT_AGAINST = ENTERED_VOTES.filter(vote => vote !== 'AGAINST');

/**
 * What the office enters for one item from its Draft Minutes (issue 1029): the
 * decision number, what the body decided, and who did not vote FOR. It is a step
 * of the row panel, so an item is filled in the same place where a document is
 * linked.
 */
export function ItemEntryForm({
    cityId, meetingId, subject, saved, initialNumber, present, members, parties, hasEntry, hasNext, linkedNumber, changes, orderByNumbers, groupByParty,
    onSaved, onClose, toList, toAda, toManual,
}: {
    cityId: string;
    meetingId: string;
    subject: { id: string; label: string; title: string };
    saved: SavedItemEntry;
    /** The decision number that the person searched for before they came to the form; empty when there is none. */
    initialNumber: string;
    /** The members present at the item, by the derivation; null while no roll call exists. */
    present: ReadonlySet<string> | null;
    members: ReadonlyMap<string, EntryMember>;
    parties: EntryParty[];
    /** The office entered this item before: it can take the entry back. */
    hasEntry: boolean;
    /** Another item is still empty: the save can move on to it. */
    hasNext: boolean;
    /** The number of the document linked to the item, when one is. */
    linkedNumber: string | null;
    /** The arrivals and departures of the office at the item, saved or typed in the open attendance form. */
    changes: EnteredAt[];
    /** The decision numbers give the order of discussion, so an item with no number has an assumed place in it. */
    orderByNumbers: boolean;
    /** The πίνακας of the body names a party that voted as one, as on a council. */
    groupByParty: boolean;
    onSaved: (result: MeetingEntryResult<unknown> | null, next: boolean) => Promise<void>;
    onClose: () => void;
    /** Back to the documents Diavgeia has for the meeting; null when it has none to offer. */
    toList: (() => void) | null;
    toAda: (() => void) | null;
    toManual: () => void;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const tTable = useTranslations('decisionsTable');
    /** The number that the office saved or typed here, also when it emptied the field; null before that, and the number of the search shows. */
    const [ownNumber, setOwnNumber] = useState<string | null>(saved.number || null);
    const number = ownNumber ?? initialNumber;
    const [outcome, setOutcome] = useState<EntryOutcome | null>(saved.outcome);
    const [picks, setPicks] = useState<EntryPick[]>(saved.picks);
    const [picksOpen, setPicksOpen] = useState(saved.picks.length > 0);
    const [summary, setSummary] = useState(saved.summary);
    const [summaryOpen, setSummaryOpen] = useState(saved.summary !== '');
    const [title, setTitle] = useState(subject.title);
    const [titleOpen, setTitleOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirmingClear, setConfirmingClear] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const voted = outcome === 'unanimous' || outcome === 'majority';
    const namedPicks = outcome === 'majority' ? picks : outcome === 'unanimous' ? picks.filter(p => p.vote !== 'AGAINST') : [];
    const votes = [...expandPicks(namedPicks, present, members)].map(([personId, voteType]) => ({ personId, voteType }));
    const counted = outcome === 'unanimous' || outcome === 'majority' ? entryResult({ chosen: outcome, votes, present }) : null;
    const resultLine = () => {
        if (counted === null) return outcome === 'withdrawn' ? t('withdrawn') : tTable('docx.result.noDecision');
        if (counted.result !== 'rejected' || counted.votes === null) return tTable(`docx.result.${counted.result}`);
        const { againstCount, forCount } = calculateVoteResult(counted.votes);
        return t('previewRejected', { against: againstCount, for: forCount });
    };

    const run = async (action: () => Promise<MeetingEntryResult<unknown>>, next: boolean) => {
        setBusy(true);
        setError(null);
        try {
            await onSaved(await callEntryAction(action), next);
        } finally {
            setBusy(false);
        }
    };

    const save = (next: boolean) => {
        if (outcome === null) { setError(t('pickOutcome')); return; }
        if (outcome === 'majority' && !picks.some(p => p.vote === 'AGAINST')) { setError(t('majorityNeedsAgainst')); return; }
        const newTitle = titleOpen && title.trim() && title.trim() !== subject.title ? title.trim() : null;
        void run(() => saveItemEntry(cityId, meetingId, {
            subjectId: subject.id,
            title: newTitle,
            withdrawn: outcome === 'withdrawn',
            decisionNumber: voted ? number : '',
            summary: outcome === 'withdrawn' ? '' : summary,
            // A withdrawn item has no result; the schema still wants one.
            result: outcome === 'withdrawn' ? 'unanimous' : outcome,
            picks: namedPicks,
        }), next);
    };

    const previewLines = outcome === null ? [] : [
        resultLine(),
        ...(outcome !== 'withdrawn' && summaryOpen && summary.trim() ? [summary.trim()] : []),
        // The names as the πίνακας groups them, from the votes and not from the picks: a member has one vote.
        ...(counted && hasRecordedVote(counted.result) ? namedVoteGroups(votes, votersAt(present, members), previewVoters(members, parties), groupByParty) : [])
            .map(({ vote, entries }) => `${t(`vote.${vote}`)}: ${entries.map(entry => namedEntryText(entry, t)).join(', ')}`),
    ];

    return (
        <div className="space-y-4">
            <h3 className="text-[15px] font-semibold first-letter:uppercase">{t('formTitle', { subject: subject.label })}</h3>

            <div className="space-y-1.5">
                <label htmlFor={`entry-number-${subject.id}`} className="text-sm font-semibold">
                    {t('numberLabel')} <span className="text-[13px] font-normal text-muted-foreground">· {t('numberFrom')}</span>
                </label>
                <div className="flex flex-wrap items-center gap-3">
                    <Input
                        id={`entry-number-${subject.id}`}
                        inputMode="numeric"
                        value={voted || outcome === null ? number : ''}
                        onChange={e => setOwnNumber(e.target.value)}
                        disabled={!voted && outcome !== null}
                        placeholder={!voted && outcome !== null ? t('numberNotNeeded') : t('numberPlaceholder')}
                        className="w-40"
                    />
                    <span className="min-w-0 flex-1 text-[13px] text-muted-foreground">
                        {!voted && outcome !== null ? null
                            : linkedNumber ? t('numberLinked', { number: linkedNumber })
                                : number.trim() ? t('numberNotPublished') : t('numberLater')}
                    </span>
                </div>
            </div>

            <div role="group" aria-label={t('outcomeLabel')} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {ENTRY_OUTCOMES.map(option => (
                    <button
                        key={option}
                        type="button"
                        aria-pressed={outcome === option}
                        disabled={busy}
                        onClick={() => { setOutcome(option); setError(null); }}
                        className={cn(
                            'flex flex-col gap-0.5 border bg-background px-3 py-2.5 text-left text-sm',
                            outcome === option ? 'border-foreground ring-1 ring-foreground' : 'hover:border-foreground/40',
                        )}
                    >
                        <span className="font-semibold">{t(`outcome.${option}`)}</span>
                        <span className="text-[13px] text-muted-foreground">{t(`outcomeHint.${option}`)}</span>
                    </button>
                ))}
            </div>

            {changes.length > 0 && (outcome === 'withdrawn' || (outcome === 'none' && orderByNumbers)) && (
                <p role="status" className="text-[13px] text-amber-700">
                    {t(orderByNumbers ? 'changesAtEstimatedPlace' : 'changesAtWithdrawn', { people: changes.map(change => t('removeItemChange', change)).join(', ') })}
                </p>
            )}

            {outcome === 'majority' && (
                <div className="space-y-2">
                    <div className="text-sm font-semibold">
                        {t('picksQuestion')} <span className="text-[13px] font-normal text-muted-foreground">· {t('picksRest')}</span>
                    </div>
                    <PicksEditor picks={picks} onChange={setPicks} present={present} members={members} parties={parties} votes={ENTERED_VOTES} />
                </div>
            )}
            {outcome === 'unanimous' && picksOpen && (
                <div className="space-y-2">
                    <div className="text-sm font-semibold">{t('picksUnanimous')}</div>
                    <PicksEditor picks={namedPicks} onChange={setPicks} present={present} members={members} parties={parties} votes={VOTES_WITHOUT_AGAINST} />
                </div>
            )}
            {voted && present === null && (
                <p className="text-[13px] text-amber-700">{t('rollCallFirst')}</p>
            )}

            {outcome !== null && (
                <div className="flex flex-wrap gap-x-5 gap-y-1">
                    {outcome === 'unanimous' && !picksOpen && <QuietButton onClick={() => setPicksOpen(true)}>+ {t('addOtherVote')}</QuietButton>}
                    {outcome !== 'withdrawn' && !summaryOpen && <QuietButton onClick={() => setSummaryOpen(true)}>+ {t('addSummary')}</QuietButton>}
                    {!titleOpen && <QuietButton onClick={() => setTitleOpen(true)}>{t('changeTitle')}</QuietButton>}
                </div>
            )}
            {outcome !== null && outcome !== 'withdrawn' && summaryOpen && (
                <label className="flex flex-col gap-1.5 text-sm font-semibold">
                    <span>{t('summaryLabel')} <span className="text-[13px] font-normal text-muted-foreground">· {t('summaryHint')}</span></span>
                    <Textarea rows={2} value={summary} onChange={e => setSummary(e.target.value)} placeholder={t('summaryPlaceholder')} className="font-normal" />
                </label>
            )}
            {titleOpen && (
                <label className="flex flex-col gap-1.5 text-sm font-semibold">
                    {t('titleLabel')}
                    <Textarea rows={2} value={title} onChange={e => setTitle(e.target.value)} className="font-normal" />
                </label>
            )}

            {previewLines.length > 0 && (
                <div className="space-y-1 border bg-background px-4 py-3 text-sm">
                    <div className="text-xs font-semibold text-muted-foreground">{t('previewLabel')}</div>
                    {previewLines.map((line, i) => <div key={i} className={i === 0 ? 'font-medium' : undefined}>{line}</div>)}
                </div>
            )}

            {error && <p className="text-sm text-destructive">{error}</p>}

            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    {hasEntry && (
                        <>
                            <QuietButton disabled={busy} onClick={() => setConfirmingClear(true)}>{t('clearEntry')}</QuietButton>
                            <ConfirmDeleteDialog
                                open={confirmingClear}
                                onOpenChange={setConfirmingClear}
                                title={t('clearEntry')}
                                description={t('clearEntryConfirm')}
                                itemName={subject.title}
                                onConfirm={async () => {
                                    await run(() => clearItemEntry(cityId, meetingId, subject.id), false);
                                    setConfirmingClear(false);
                                }}
                            />
                        </>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
                    <Button type="button" disabled={busy} onClick={() => save(hasNext)}>
                        {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        {hasNext ? `${t('saveNext')} →` : t('save')}
                    </Button>
                </div>
            </div>

            {!linkedNumber && (
                <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-[13px] text-muted-foreground">
                    <span>{t('alreadyPublished')}</span>
                    {toList && <QuietButton disabled={busy} onClick={toList}>{t('toList')}</QuietButton>}
                    {toList && toAda && <span aria-hidden>&middot;</span>}
                    {toAda && <QuietButton disabled={busy} onClick={toAda}>{t('toAda')}</QuietButton>}
                    <span aria-hidden>&middot;</span>
                    <QuietButton disabled={busy} onClick={toManual}>{t('toPdf')}</QuietButton>
                </div>
            )}
        </div>
    );
}

type EntryT = ReturnType<typeof useTranslations>;

/** The members as the preview names them: with the full name, also in the parenthesis of their party. */
function previewVoters(members: ReadonlyMap<string, EntryMember>, parties: EntryParty[]): Map<string, TableVoter> {
    return new Map([...members].map(([id, member]) => [id, {
        name: member.name, surname: member.name, partyId: member.partyId, partyName: parties.find(p => p.id === member.partyId)?.name ?? null,
    }]));
}

/** One name under a vote in the preview: a small party with its members, a large one with how many, a member with their party. */
function namedEntryText(entry: NamedVoteEntry, t: EntryT): string {
    if (entry.kind === 'person') return entry.partyName ? `${entry.name} (${entry.partyName})` : entry.name;
    return `${entry.partyName} (${entry.surnames.length <= 6 ? entry.surnames.join(', ') : t('partyPresent', { n: entry.surnames.length })})`;
}

/** The parties and members the office names with a vote other than FOR: a line each, with its vote, and two ways to add one. */
function PicksEditor({ picks, onChange, present, members, parties, votes }: {
    picks: EntryPick[];
    onChange: (picks: EntryPick[]) => void;
    present: ReadonlySet<string> | null;
    members: ReadonlyMap<string, EntryMember>;
    parties: EntryParty[];
    /** The votes this item offers; the first is what a new pick starts with. */
    votes: readonly EnteredVote[];
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const pickedParties = new Set(picks.flatMap(p => (p.kind === 'party' ? [p.partyId] : [])));
    const pickedPeople = new Set(picks.flatMap(p => (p.kind === 'person' ? [p.personId] : [])));
    const offeredParties = parties.filter(p => !pickedParties.has(p.id) && presentMembersOf(p.id, present, members).length > 0);
    const offeredMembers = [...votersAt(present, members)]
        .filter(id => !pickedPeople.has(id))
        .map(id => members.get(id)!)
        .sort((a, b) => a.name.localeCompare(b.name, 'el'));
    const keyOf = (pick: EntryPick) => `${pick.kind}-${pick.kind === 'party' ? pick.partyId : pick.personId}`;
    const setVote = (key: string, vote: EnteredVote) => onChange(picks.map(p => (keyOf(p) === key ? { ...p, vote } : p)));

    return (
        <div className="space-y-2">
            {picks.map(pick => {
                const party = pick.kind === 'party' ? parties.find(p => p.id === pick.partyId) : undefined;
                // A party of a few members shows who they are; a large one, how many.
                const partyMembers = pick.kind === 'party' ? presentMembersOf(pick.partyId, present, members) : [];
                const names = pick.kind !== 'party' ? null
                    : partyMembers.length <= 6 ? partyMembers.map(m => m.name).join(', ') : t('partyPresent', { n: partyMembers.length });
                const member = pick.kind === 'person' ? members.get(pick.personId) : undefined;
                const memberParty = member?.partyId ? parties.find(p => p.id === member.partyId) : undefined;
                const key = keyOf(pick);
                return (
                    <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-2 border bg-background px-3 py-2 text-sm">
                        <span className="flex min-w-0 flex-1 basis-56 items-center gap-2">
                            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: (party ?? memberParty)?.colorHex ?? '#a8a29e' }} />
                            <span className="font-medium">{party?.name ?? member?.name}</span>
                            {names && <span className="text-xs text-muted-foreground">· {names}</span>}
                            {memberParty && <span className="text-xs text-muted-foreground">({memberParty.name})</span>}
                        </span>
                        <span role="group" aria-label={t('voteOf', { name: party?.name ?? member?.name ?? '' })} className="flex border">
                            {votes.map((vote, i) => (
                                <button
                                    key={vote}
                                    type="button"
                                    aria-pressed={pick.vote === vote}
                                    onClick={() => setVote(key, vote)}
                                    className={cn('px-2.5 py-1 text-xs', i > 0 && 'border-l', pick.vote === vote ? 'bg-foreground font-semibold text-background' : 'hover:bg-muted')}
                                >
                                    {t(`vote.${vote}`)}
                                </button>
                            ))}
                        </span>
                        <button type="button" aria-label={t('removePick')} className="p-1 text-muted-foreground hover:text-foreground" onClick={() => onChange(picks.filter(p => keyOf(p) !== key))}>
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                );
            })}
            <div className="flex flex-wrap items-center gap-2">
                <Select value="" onValueChange={partyId => onChange([...picks, { kind: 'party', partyId, vote: votes[0] }])}>
                    <SelectTrigger className="h-8 w-auto gap-1 px-2.5 text-sm" aria-label={t('pickParty')} disabled={offeredParties.length === 0}>
                        <Plus className="h-3.5 w-3.5" /><span>{t('addParty')}</span>
                    </SelectTrigger>
                    <SelectContent>
                        {offeredParties.map(p => (
                            <SelectItem key={p.id} value={p.id}>
                                {p.name} · {t('partyPresent', { n: presentMembersOf(p.id, present, members).length })}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select value="" onValueChange={personId => onChange([...picks, { kind: 'person', personId, vote: votes[0] }])}>
                    <SelectTrigger className="h-8 w-auto gap-1 px-2.5 text-sm" aria-label={t('pickMember')} disabled={offeredMembers.length === 0}>
                        <Plus className="h-3.5 w-3.5" /><span>{t('addMember')}</span>
                    </SelectTrigger>
                    <SelectContent>
                        {offeredMembers.map(m => {
                            const party = m.partyId ? parties.find(p => p.id === m.partyId) : undefined;
                            return <SelectItem key={m.id} value={m.id}>{m.name}{party ? ` (${party.name})` : ''}</SelectItem>;
                        })}
                    </SelectContent>
                </Select>
            </div>
        </div>
    );
}
