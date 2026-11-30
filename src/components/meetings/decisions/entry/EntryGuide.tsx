"use client";

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ANSWER_ROW, ANSWER_ROW_TEXT, PANEL_SHELL } from '@/components/meetings/decisions/controls';
import { useOutOfAgendaControls, type OutOfAgendaAnswer } from '@/components/meetings/decisions/entry/OutOfAgendaControls';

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
    deadline, attendance, outOfAgenda, items, attendanceOpen, onToggleAttendance, attendancePanel, onStartItems,
}: {
    /** The last day of the five the law gives for posting the table, formatted; null once it has passed. */
    deadline: string | null;
    attendance: { done: boolean; detail: string; fromDocument: boolean };
    /** `locked`: the transcript is processed, so the list changes no more from here. */
    outOfAgenda: OutOfAgendaAnswer & { locked: boolean };
    items: { empty: number; detail: string; next: string | null };
    attendanceOpen: boolean;
    onToggleAttendance: () => void;
    attendancePanel: ReactNode;
    onStartItems: () => void;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const controls = useOutOfAgendaControls(outOfAgenda);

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
                {!outOfAgenda.locked && controls.actions}
            </Step>
            {!outOfAgenda.locked && controls.items && (
                <div className="border-t border-border/60 px-5 py-3 md:pl-[60px]">{controls.items}</div>
            )}
            {!outOfAgenda.locked && controls.form && <div className={PANEL_SHELL}>{controls.form}</div>}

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
