"use client";

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn, normalizeText } from '@/lib/utils';
import { QuietButton } from '@/components/meetings/decisions/controls';
import { saveAttendance, type MeetingEntryResult } from '@/lib/actions/meetingEntry';
import type { MeetingEntry } from '@/lib/db/meetingEntry';
import { itemAfter, missingChanges, openAtStart, statusAtStart } from '@/lib/derivation/placeEvents';
import { callEntryAction } from './ItemEntryForm';
import { attendanceCount, type EntryMember } from './picks';

type ChangeKind = 'ARRIVAL' | 'DEPARTURE';
export interface DraftChange { personId: string; kind: ChangeKind; subjectId: string }

/**
 * The attendance of the meeting as the office enters it (issue 1029): who was
 * absent at the start, and who arrived or left during the meeting. Everyone
 * starts present, because that is the shorter list to correct. The mark of a
 * member who arrived or left follows from their changes, so it is not edited by
 * hand, unless the changes do not settle it (`statusAtStart`). Where the entry
 * contradicts itself or leaves the start open, a notice says so, and the save
 * stays possible. Nothing is written before «Αποθήκευση».
 */
export function AttendancePanel({ cityId, meetingId, members, rollCall, changes, items, discussionOrder, discussionOrderKnown, onChangesTyped, onSaved, onClose }: {
    cityId: string;
    meetingId: string;
    /** The members of the body, and the mayor who is not one (`onBody` false), in the order the list shows them. */
    members: EntryMember[];
    rollCall: MeetingEntry['rollCall'];
    changes: MeetingEntry['changes'];
    /** The items in table order. A new change names one that is not withdrawn; a saved one can name an item that the office withdrew later. */
    items: Array<{ id: string; label: string; withdrawn: boolean }>;
    /** The order in which the derivation reads the changes, the withdrawn items included. */
    discussionOrder: MeetingEntry['discussionOrder'];
    /** False while that order can still change, so that a notice can be about an entry that is correct. */
    discussionOrderKnown: boolean;
    /** The arrivals and departures as the form has them now, for the texts of the page that name them; null once the form closes. The same function in each render. */
    onChangesTyped: (changes: readonly DraftChange[] | null) => void;
    /** Called with the result of the save, and with null when the call itself failed. */
    onSaved: (result: MeetingEntryResult<unknown> | null) => Promise<void>;
    onClose: () => void;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const [markedAbsent, setMarkedAbsent] = useState<ReadonlySet<string>>(() => new Set(rollCall.filter(r => r.status === 'ABSENT').map(r => r.personId)));
    const [draftChanges, setDraftChanges] = useState<DraftChange[]>(() => changes.flatMap(c => (
        c.subjectId && (c.kind === 'ARRIVAL' || c.kind === 'DEPARTURE') ? [{ personId: c.personId, kind: c.kind, subjectId: c.subjectId }] : []
    )));
    /** The members whom the office itself marked absent. A saved mark that followed from the changes is not one. */
    const [saidAbsent, setSaidAbsent] = useState<ReadonlySet<string>>(() => {
        const followed = statusAtStart(discussionOrder, changes);
        return new Set([...markedAbsent].filter(id => !followed.has(id)));
    });
    const [query, setQuery] = useState('');
    const [personId, setPersonId] = useState('');
    const [kind, setKind] = useState<ChangeKind>('DEPARTURE');
    const [subjectId, setSubjectId] = useState('');
    const [busy, setBusy] = useState(false);

    // The office can remove an out-of-agenda item while this form is open: what is typed at
    // the item goes to the next one, as the server moves what is saved (`removeOutOfAgendaItem`).
    const [shownOrder, setShownOrder] = useState(discussionOrder);
    if (shownOrder !== discussionOrder) {
        const gone = (id: string) => shownOrder.some(i => i.id === id) && !discussionOrder.some(i => i.id === id);
        const moved = draftChanges.flatMap(c => {
            const next = gone(c.subjectId) ? itemAfter(shownOrder, c.subjectId, discussionOrder) : c.subjectId;
            return next ? [{ ...c, subjectId: next }] : [];
        });
        // The changes can stop showing the mark at the start: two of them meet at one item, or the
        // last item is removed or withdrawn. The mark then stays as they gave it, unless the office set it.
        const before = statusAtStart(shownOrder, draftChanges), after = statusAtStart(discussionOrder, moved);
        const kept = new Set([...before.keys()].filter(id => !after.has(id) && !saidAbsent.has(id)));
        setShownOrder(discussionOrder);
        if (kept.size > 0) setMarkedAbsent(new Set(members.map(m => m.id).filter(id => (kept.has(id) ? before.get(id) === 'ABSENT' : markedAbsent.has(id)))));
        if (moved.some((c, i) => c.subjectId !== draftChanges[i].subjectId) || moved.length < draftChanges.length) setDraftChanges(moved);
        if (gone(subjectId)) setSubjectId('');
    }

    useEffect(() => { onChangesTyped(draftChanges); }, [draftChanges, onChangesTyped]);
    useEffect(() => () => onChangesTyped(null), [onChangesTyped]);

    const nameOf = useMemo(() => new Map(members.map(m => [m.id, m.name])), [members]);
    const labelOf = useMemo(() => new Map(items.map(i => [i.id, i.label])), [items]);
    /** The marks that follow from the changes, by the derivation's rule. The mark of the office (`markedAbsent`) decides for everyone else, and again for a member whose last change goes. */
    const atStart = useMemo(() => statusAtStart(discussionOrder, draftChanges), [discussionOrder, draftChanges]);
    const absent = new Set(members.filter(m => (atStart.has(m.id) ? atStart.get(m.id) === 'ABSENT' : markedAbsent.has(m.id))).map(m => m.id));
    const missing = missingChanges(discussionOrder, draftChanges, new Map(members.map(m => [m.id, absent.has(m.id) || saidAbsent.has(m.id) ? 'ABSENT' : 'PRESENT'])));
    const estimated = new Set(discussionOrder.filter(i => i.placeEstimated).map(i => i.id));
    const notices = [
        // Such an item can stand at a wrong place until the transcript, and the attendance with it.
        ...new Set(draftChanges.filter(c => estimated.has(c.subjectId)).map(c => t('changeAtEstimatedPlace', {
            name: nameOf.get(c.personId) ?? c.personId, kind: c.kind, item: labelOf.get(c.subjectId) ?? '',
        }))),
        ...[...openAtStart(discussionOrder, draftChanges)].map(([id, item]) => t('openAtStart', {
            name: nameOf.get(id) ?? id, item: labelOf.get(item) ?? '', status: absent.has(id) ? 'ABSENT' : 'PRESENT',
        })),
        ...[...missing].map(([id, change]) => (change.first && change.kind === 'ARRIVAL' && saidAbsent.has(id)
            ? t('leftThoughAbsent', { name: nameOf.get(id) ?? id, item: labelOf.get(change.subjectId) ?? '' })
            : t(change.kind === 'ARRIVAL' ? 'missingArrival' : 'missingDeparture', { name: nameOf.get(id) ?? id }))),
    ];
    const needle = normalizeText(query.trim());
    const shown = needle ? members.filter(m => normalizeText(m.name).includes(needle)) : members;
    const absentMembers = members.filter(m => absent.has(m.id));
    const onBody = new Set(members.filter(m => m.onBody).map(m => m.id));
    const count = attendanceCount(members.map(m => ({ personId: m.id, status: absent.has(m.id) ? 'ABSENT' : 'PRESENT' })), id => onBody.has(id));

    const mark = (id: string, isAbsent: boolean) => {
        for (const set of [setMarkedAbsent, setSaidAbsent]) set(current => {
            const next = new Set(current);
            if (isAbsent) next.add(id); else next.delete(id);
            return next;
        });
    };

    const addChange = () => {
        if (!personId || !subjectId) return;
        setDraftChanges([...draftChanges, { personId, kind, subjectId }]);
        setPersonId(''); setSubjectId('');
    };

    const save = async () => {
        setBusy(true);
        try {
            await onSaved(await callEntryAction(() => saveAttendance(cityId, meetingId, {
                rollCall: members.map(m => ({ personId: m.id, status: absent.has(m.id) ? 'ABSENT' as const : 'PRESENT' as const })),
                changes: draftChanges,
            })));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-4">
            <div className="space-y-1">
                <h3 className="text-[15px] font-semibold">{t('attendanceTitle')}</h3>
                <p className="text-[13px] text-muted-foreground">{t('attendanceHint')} {t('attendanceFollowsChange')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
                <Input
                    aria-label={t('memberSearch')}
                    placeholder={t('memberSearch')}
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    className="h-9 w-64"
                />
                <span className="text-[13px] text-muted-foreground">
                    {t('attendanceCount', count)}
                </span>
            </div>
            {absentMembers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="font-semibold text-destructive">{t('absentLabel')}</span>
                    {absentMembers.map(m => (atStart.has(m.id) ? (
                        <span key={m.id} className="border border-destructive/40 px-2 py-0.5 text-destructive">{m.name}</span>
                    ) : (
                        <button
                            key={m.id}
                            type="button"
                            className="border border-destructive/40 px-2 py-0.5 text-destructive hover:bg-destructive/5"
                            aria-label={t('markPresent', { name: m.name })}
                            onClick={() => mark(m.id, false)}
                        >
                            {m.name} ×
                        </button>
                    )))}
                </div>
            )}
            <div className="grid gap-x-5 gap-y-2 border bg-background px-4 py-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {shown.map(m => (
                    <label key={m.id} className={cn('flex items-center gap-2 text-sm', absent.has(m.id) && 'font-semibold text-destructive')}>
                        <Checkbox checked={!absent.has(m.id)} disabled={atStart.has(m.id)} onCheckedChange={value => mark(m.id, value !== true)} />
                        {m.name}
                    </label>
                ))}
                {shown.length === 0 && <span className="text-[13px] text-muted-foreground">{t('memberNoMatch')}</span>}
            </div>

            <div className="space-y-2">
                <div className="space-y-1">
                    <h3 className="text-[15px] font-semibold">{t('changesQuestion')}</h3>
                    <p className="text-[13px] text-muted-foreground">{t('changesLater')}</p>
                </div>
                {draftChanges.map((change, index) => (
                    <div key={`${change.personId}-${change.kind}-${change.subjectId}-${index}`} className="flex flex-wrap items-center gap-3 border bg-background px-3 py-2 text-sm">
                        <span aria-hidden className={cn('font-mono font-bold', change.kind === 'DEPARTURE' ? 'text-destructive' : 'text-green-700')}>
                            {change.kind === 'DEPARTURE' ? '−' : '+'}
                        </span>
                        <span className="min-w-0 flex-1">
                            {t('changeLine', { name: nameOf.get(change.personId) ?? change.personId, kind: change.kind, item: labelOf.get(change.subjectId) ?? '' })}
                        </span>
                        <QuietButton disabled={busy} onClick={() => setDraftChanges(draftChanges.filter((_, i) => i !== index))}>{t('removePick')}</QuietButton>
                    </div>
                ))}
                {notices.length > 0 && (
                    <div role="status" className="space-y-1 text-[13px] text-amber-700">
                        {notices.map(notice => <p key={notice}>{notice}</p>)}
                        {missing.size > 0 && !discussionOrderKnown && <p>{t('orderCanChange')}</p>}
                    </div>
                )}
                <div className="grid items-end gap-2 md:grid-cols-[minmax(0,1.2fr)_150px_minmax(0,1.5fr)_auto]">
                    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {t('changeMember')}
                        <Select value={personId} onValueChange={setPersonId}>
                            <SelectTrigger className="h-9 bg-background text-sm text-foreground"><SelectValue placeholder={t('pickMember')} /></SelectTrigger>
                            <SelectContent>{members.map(m => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}</SelectContent>
                        </Select>
                    </label>
                    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {t('changeKind')}
                        <Select value={kind} onValueChange={value => setKind(value === 'ARRIVAL' ? 'ARRIVAL' : 'DEPARTURE')}>
                            <SelectTrigger className="h-9 bg-background text-sm text-foreground"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="DEPARTURE">{t('changeDeparture')}</SelectItem>
                                <SelectItem value="ARRIVAL">{t('changeArrival')}</SelectItem>
                            </SelectContent>
                        </Select>
                    </label>
                    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {t('changeItem')}
                        <Select value={subjectId} onValueChange={setSubjectId}>
                            <SelectTrigger className="h-9 bg-background text-sm text-foreground"><SelectValue placeholder={t('changePickItem')} /></SelectTrigger>
                            <SelectContent>{items.filter(i => !i.withdrawn && discussionOrder.some(d => d.id === i.id)).map(i => <SelectItem key={i.id} value={i.id}>{i.label}</SelectItem>)}</SelectContent>
                        </Select>
                    </label>
                    <Button type="button" variant="outline" size="sm" className="h-9" disabled={!personId || !subjectId} onClick={addChange}>{t('add')}</Button>
                </div>
                <p className="text-[13px] text-muted-foreground">{t('changeHint')}</p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
                <Button type="button" disabled={busy} onClick={() => { void save(); }}>
                    {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                    {t('save')}
                </Button>
            </div>
        </div>
    );
}
