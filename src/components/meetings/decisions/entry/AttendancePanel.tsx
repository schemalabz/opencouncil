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
import type { EntryMember } from './picks';

type ChangeKind = 'ARRIVAL' | 'DEPARTURE';
interface DraftChange { personId: string; kind: ChangeKind; subjectId: string }

/**
 * The attendance of the meeting as the office enters it (issue 1029): who was
 * absent at the start, and who arrived or left during the meeting. Everyone
 * starts present, because that is the shorter list to correct. Nothing is
 * written before «Αποθήκευση».
 */
export function AttendancePanel({ cityId, meetingId, members, rollCall, changes, items, onSaved, onClose }: {
    cityId: string;
    meetingId: string;
    /** The members of the body, in the order the list shows them. */
    members: EntryMember[];
    rollCall: MeetingEntry['rollCall'];
    changes: MeetingEntry['changes'];
    /** The items a change can name, in table order. */
    items: Array<{ id: string; label: string }>;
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
    const needle = normalizeText(query.trim());
    const shown = needle ? members.filter(m => normalizeText(m.name).includes(needle)) : members;
    const absentMembers = members.filter(m => absent.has(m.id));

    const toggle = (id: string, isAbsent: boolean) => setAbsent(current => {
        const next = new Set(current);
        if (isAbsent) next.add(id); else next.delete(id);
        return next;
    });

    const addChange = () => {
        if (!personId || !subjectId) return;
        setDraftChanges(current => [...current, { personId, kind, subjectId }]);
        // Whoever arrived later was absent at the start.
        if (kind === 'ARRIVAL') toggle(personId, true);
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
                    {t('attendanceCount', { present: members.length - absentMembers.length, absent: absentMembers.length })}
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
                        <QuietButton disabled={busy} onClick={() => setDraftChanges(current => current.filter((_, i) => i !== index))}>{t('removePick')}</QuietButton>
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
                            <SelectContent>{items.map(i => <SelectItem key={i.id} value={i.id}>{i.label}</SelectItem>)}</SelectContent>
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
