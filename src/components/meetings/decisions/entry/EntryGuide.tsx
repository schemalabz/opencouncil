"use client";

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { ANSWER_ROW, ANSWER_ROW_TEXT, PANEL_SHELL, QuietButton } from '@/components/meetings/decisions/controls';

/** One of the three questions: its number or a tick, the question, its state, and the control that answers it. */
function Step({ index, done, active, title, detail, children }: {
    index: number;
    done: boolean;
    /** The question the office answers next. */
    active: boolean;
    title: string;
    detail: string;
    children: ReactNode;
}) {
    return (
        <div className={cn(ANSWER_ROW, 'items-center border-t border-border/60 px-5 py-3')}>
            <div className={cn(ANSWER_ROW_TEXT, 'flex items-center gap-3')}>
                <span
                    aria-hidden
                    className={cn(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold',
                        done ? 'bg-green-600 text-white' : active ? 'bg-foreground text-background' : 'border text-muted-foreground',
                    )}
                >
                    {done ? <Check className="h-4 w-4" /> : index}
                </span>
                <span className="min-w-0">
                    <span className="block text-sm font-semibold">{title}</span>
                    <span className="block text-[13px] text-muted-foreground">{detail}</span>
                </span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
        </div>
    );
}

/**
 * The three things the Πίνακας αποφάσεων needs before the decision documents
 * exist (issue 1029): the attendance, the out-of-agenda items, and what the
 * body decided on each item. It sits in the questions card, because these are
 * the questions of the first days after a meeting.
 */
export function EntryGuide({
    deadline, attendance, outOfAgenda, items, attendanceOpen, onToggleAttendance, attendancePanel,
    onNoOutOfAgenda, onUndoNoOutOfAgenda, onAddOutOfAgenda, onRemoveOutOfAgenda, onStartItems,
}: {
    /** The last day of the five the law gives for posting the table, formatted; null once it has passed. */
    deadline: string | null;
    attendance: { done: boolean; detail: string; fromDocument: boolean };
    /** `locked`: the transcript is processed, so the list changes no more from here. */
    /** `none`: the office answered that the meeting had none. `own`: the items the office added, which it can still remove. */
    outOfAgenda: { done: boolean; detail: string; locked: boolean; none: boolean; own: Array<{ id: string; title: string }> };
    items: { empty: number; detail: string; next: string | null };
    attendanceOpen: boolean;
    onToggleAttendance: () => void;
    attendancePanel: ReactNode;
    onNoOutOfAgenda: () => Promise<void>;
    /** Takes the answer «none» back, so the question is open again. */
    onUndoNoOutOfAgenda: () => Promise<void>;
    onRemoveOutOfAgenda: (subjectId: string) => Promise<void>;
    onAddOutOfAgenda: (title: string) => Promise<boolean>;
    onStartItems: () => void;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const [adding, setAdding] = useState(false);
    const [title, setTitle] = useState('');
    const [busy, setBusy] = useState(false);

    const withBusy = async (work: () => Promise<void>) => {
        setBusy(true);
        try { await work(); } finally { setBusy(false); }
    };

    return (
        <div>
            <p className="px-5 pb-3 text-sm text-muted-foreground">
                {deadline ? t.rich('guideIntro', { deadline, b: chunks => <b className="text-foreground">{chunks}</b> }) : t('guideIntroLate')}
            </p>

            <Step index={1} done={attendance.done} active={!attendance.done} title={t('guideAttendance')} detail={attendance.detail}>
                {!attendance.fromDocument && (
                    <Button type="button" size="sm" variant={attendance.done ? 'outline' : 'default'} onClick={onToggleAttendance}>
                        {attendance.done ? t('change') : t('guideAttendanceAction')}
                    </Button>
                )}
            </Step>
            {attendanceOpen && <div className={PANEL_SHELL}>{attendancePanel}</div>}

            <Step index={2} done={outOfAgenda.done} active={attendance.done && !outOfAgenda.done} title={t('guideOutOfAgenda')} detail={outOfAgenda.detail}>
                {!outOfAgenda.locked && (
                    <>
                        {!outOfAgenda.done && (
                            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { void withBusy(onNoOutOfAgenda); }}>{t('guideNoOutOfAgenda')}</Button>
                        )}
                        {outOfAgenda.none
                            ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { void withBusy(onUndoNoOutOfAgenda); }}>{t('change')}</Button>
                            : (
                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAdding(open => !open)}>
                                    {outOfAgenda.done ? t('add') : t('guideAddOutOfAgenda')}
                                </Button>
                            )}
                    </>
                )}
            </Step>
            {!outOfAgenda.locked && outOfAgenda.own.length > 0 && (
                <ul className="space-y-1 border-t border-border/60 px-5 py-3 md:pl-[60px]">
                    {outOfAgenda.own.map(item => (
                        <li key={item.id} className="flex items-start justify-between gap-3 text-sm">
                            <span className="min-w-0">{item.title}</span>
                            <QuietButton disabled={busy} aria-label={t('removeItem', { title: item.title })} onClick={() => { void withBusy(() => onRemoveOutOfAgenda(item.id)); }}>
                                {t('remove')}
                            </QuietButton>
                        </li>
                    ))}
                </ul>
            )}
            {adding && !outOfAgenda.locked && !outOfAgenda.none && (
                <form
                    className={cn(PANEL_SHELL, 'space-y-3')}
                    onSubmit={e => {
                        e.preventDefault();
                        if (!title.trim()) return;
                        void withBusy(async () => { if (await onAddOutOfAgenda(title.trim())) { setTitle(''); setAdding(false); } });
                    }}
                >
                    <label className="flex flex-col gap-1.5 text-sm font-semibold">
                        {t('addOutOfAgenda')}
                        <Textarea rows={2} value={title} onChange={e => setTitle(e.target.value)} placeholder={t('addOutOfAgendaPlaceholder')} className="bg-background font-normal" />
                    </label>
                    <p className="text-[13px] text-muted-foreground">{t('outOfAgendaLockNote')}</p>
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="outline" disabled={busy} onClick={() => setAdding(false)}>{t('cancel')}</Button>
                        <Button type="submit" disabled={busy || !title.trim()}>
                            {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                            {t('guideAddItem')}
                        </Button>
                    </div>
                </form>
            )}

            <Step index={3} done={items.empty === 0} active={attendance.done && outOfAgenda.done && items.empty > 0} title={t('guideItems')} detail={items.detail}>
                {items.next && (
                    <Button type="button" size="sm" variant={attendance.done && outOfAgenda.done ? 'default' : 'outline'} onClick={onStartItems}>
                        {t('guideItemsAction', { item: items.next })}
                    </Button>
                )}
            </Step>
        </div>
    );
}
