"use client";

import { useMemo, useState } from 'react';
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
import { callEntryAction } from './ItemEntryForm';
import { attendanceCount, type EntryMember } from './picks';

type ChangeKind = 'ARRIVAL' | 'DEPARTURE';
interface DraftChange { personId: string; kind: ChangeKind; subjectId: string }

/**
 * The kind of the member's first change, in the order of the items. An arrival
 * and a departure at one item have no order, so that departure is not earlier:
 * the arrival counts. A change at an item with no position has no effect in the
 * derivation, so it does not count.
 */
function firstChangeKind(changes: DraftChange[], personId: string, positionOf: ReadonlyMap<string, number>): ChangeKind | null {
    const own = changes.flatMap(c => {
        const position = positionOf.get(c.subjectId);
        return c.personId === personId && position !== undefined ? [{ kind: c.kind, position }] : [];
    });
    if (own.length === 0) return null;
    const first = Math.min(...own.map(c => c.position));
    return own.some(c => c.position === first && c.kind === 'ARRIVAL') ? 'ARRIVAL' : 'DEPARTURE';
}

/**
 * The attendance of the meeting as the office enters it (issue 1029): who was
 * absent at the start, and who arrived or left during the meeting. Everyone
 * starts present, because that is the shorter list to correct. Nothing is
 * written before «Αποθήκευση».
 */
export function AttendancePanel({ cityId, meetingId, members, rollCall, changes, items, onSaved, onClose }: {
    cityId: string;
    meetingId: string;
    /** The members of the body, and the mayor who is not one (`onBody` false), in the order the list shows them. */
    members: EntryMember[];
    rollCall: MeetingEntry['rollCall'];
    changes: MeetingEntry['changes'];
    /** The items in table order. A new change names one that is not withdrawn; a saved one can name an item that the office withdrew later. */
    items: Array<{ id: string; label: string; withdrawn: boolean }>;
    /** Called with the result of the save, and with null when the call itself failed. */
    onSaved: (result: MeetingEntryResult<unknown> | null) => Promise<void>;
    onClose: () => void;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const [absent, setAbsent] = useState<ReadonlySet<string>>(() => new Set(rollCall.filter(r => r.status === 'ABSENT').map(r => r.personId)));
    const [draftChanges, setDraftChanges] = useState<DraftChange[]>(() => changes.flatMap(c => (
        c.subjectId && (c.kind === 'ARRIVAL' || c.kind === 'DEPARTURE') ? [{ personId: c.personId, kind: c.kind, subjectId: c.subjectId }] : []
    )));
    const [query, setQuery] = useState('');
    const [personId, setPersonId] = useState('');
    const [kind, setKind] = useState<ChangeKind>('DEPARTURE');
    const [subjectId, setSubjectId] = useState('');
    const [busy, setBusy] = useState(false);

    const nameOf = useMemo(() => new Map(members.map(m => [m.id, m.name])), [members]);
    const labelOf = useMemo(() => new Map(items.map(i => [i.id, i.label])), [items]);
    /**
     * A withdrawn item keeps its position: a change there takes effect at the next
     * item that is not withdrawn (`moveChangesOffWithdrawn`), so its place among the
     * member's changes stays. After the last such item, a change has no effect.
     */
    const positionOf = useMemo(() => {
        const end = items.findLastIndex(item => !item.withdrawn) + 1;
        return new Map(items.slice(0, end).map((item, index) => [item.id, index]));
    }, [items]);
    const needle = normalizeText(query.trim());
    const shown = needle ? members.filter(m => normalizeText(m.name).includes(needle)) : members;
    const absentMembers = members.filter(m => absent.has(m.id));
    const onBody = new Set(members.filter(m => m.onBody).map(m => m.id));
    const count = attendanceCount(members.map(m => ({ personId: m.id, status: absent.has(m.id) ? 'ABSENT' : 'PRESENT' })), id => onBody.has(id));

    const toggle = (id: string, isAbsent: boolean) => setAbsent(current => {
        const next = new Set(current);
        if (isAbsent) next.add(id); else next.delete(id);
        return next;
    });

    /**
     * Whoever arrived first was absent at the start; whoever left first was there,
     * and a later arrival is a return. The mark follows only when the member's
     * first change turns into or from an arrival, so a mark set by hand stays.
     */
    const editChanges = (next: DraftChange[], changedPersonId: string) => {
        const before = firstChangeKind(draftChanges, changedPersonId, positionOf);
        const after = firstChangeKind(next, changedPersonId, positionOf);
        setDraftChanges(next);
        if (after === 'ARRIVAL' && before !== 'ARRIVAL') toggle(changedPersonId, true);
        if (after === 'DEPARTURE' && before === 'ARRIVAL') toggle(changedPersonId, false);
    };

    const addChange = () => {
        if (!personId || !subjectId) return;
        editChanges([...draftChanges, { personId, kind, subjectId }], personId);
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
                <p className="text-[13px] text-muted-foreground">{t('attendanceHint')}</p>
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
                    {absentMembers.map(m => (
                        <button
                            key={m.id}
                            type="button"
                            className="border border-destructive/40 px-2 py-0.5 text-destructive hover:bg-destructive/5"
                            aria-label={t('markPresent', { name: m.name })}
                            onClick={() => toggle(m.id, false)}
                        >
                            {m.name} ×
                        </button>
                    ))}
                </div>
            )}
            <div className="grid gap-x-5 gap-y-2 border bg-background px-4 py-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {shown.map(m => (
                    <label key={m.id} className={cn('flex items-center gap-2 text-sm', absent.has(m.id) && 'font-semibold text-destructive')}>
                        <Checkbox checked={!absent.has(m.id)} onCheckedChange={value => toggle(m.id, value !== true)} />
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
                        <QuietButton disabled={busy} onClick={() => editChanges(draftChanges.filter((_, i) => i !== index), change.personId)}>{t('removePick')}</QuietButton>
                    </div>
                ))}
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
                            <SelectContent>{items.filter(i => !i.withdrawn).map(i => <SelectItem key={i.id} value={i.id}>{i.label}</SelectItem>)}</SelectContent>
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
