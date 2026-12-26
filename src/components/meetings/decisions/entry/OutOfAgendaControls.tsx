"use client";

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RailCard } from '@/components/ui/rail-card';
import { Textarea } from '@/components/ui/textarea';
import { QuietButton } from '@/components/meetings/decisions/controls';

/** What the office answered about the out-of-agenda items, and the writes that change the answer. */
export interface OutOfAgendaAnswer {
    done: boolean;
    detail: string;
    /** The office answered that the meeting had none. */
    none: boolean;
    /** The items the office added, which it can still remove. */
    own: Array<{ id: string; title: string }>;
    onNone: () => Promise<void>;
    /** Takes the answer «none» back, so the question is open again. */
    onUndoNone: () => Promise<void>;
    onAdd: (title: string) => Promise<boolean>;
    onRemove: (subjectId: string) => Promise<void>;
}

/**
 * The controls of the answer, in three parts that the guide and the rail card
 * place differently. `addOverNone` offers the add also next to the answer
 * «none»: an added item replaces that answer on the server.
 */
export function useOutOfAgendaControls(answer: OutOfAgendaAnswer, { addOverNone = false } = {}): {
    actions: ReactNode;
    items: ReactNode | null;
    form: ReactNode | null;
} {
    const t = useTranslations('admin.decisionsPage.entry');
    const [adding, setAdding] = useState(false);
    const [title, setTitle] = useState('');
    const [busy, setBusy] = useState(false);
    const canAdd = !answer.none || addOverNone;

    const withBusy = async (work: () => Promise<void>) => {
        setBusy(true);
        try { await work(); } finally { setBusy(false); }
    };

    return {
        actions: (
            <>
                {!answer.done && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { void withBusy(answer.onNone); }}>{t('guideNoOutOfAgenda')}</Button>
                )}
                {answer.none && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { void withBusy(answer.onUndoNone); }}>{t('change')}</Button>
                )}
                {canAdd && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAdding(open => !open)}>
                        {answer.done ? t('add') : t('guideAddOutOfAgenda')}
                    </Button>
                )}
            </>
        ),
        items: answer.own.length > 0 ? (
            <ul className="space-y-1">
                {answer.own.map(item => (
                    <li key={item.id} className="flex items-start justify-between gap-3 text-sm">
                        <span className="min-w-0">{item.title}</span>
                        <QuietButton disabled={busy} aria-label={t('removeItem', { title: item.title })} onClick={() => { void withBusy(() => answer.onRemove(item.id)); }}>
                            {t('remove')}
                        </QuietButton>
                    </li>
                ))}
            </ul>
        ) : null,
        form: adding && canAdd ? (
            <form
                className="space-y-3"
                onSubmit={e => {
                    e.preventDefault();
                    if (!title.trim()) return;
                    void withBusy(async () => { if (await answer.onAdd(title.trim())) { setTitle(''); setAdding(false); } });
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
        ) : null,
    };
}

/** The rail's way to the out-of-agenda items while the guide does not show and no summarize ran. */
export function OutOfAgendaCard({ answer }: { answer: OutOfAgendaAnswer }) {
    const t = useTranslations('admin.decisionsPage.entry');
    const { actions, items, form } = useOutOfAgendaControls(answer, { addOverNone: true });
    return (
        <RailCard title={t('guideOutOfAgenda')}>
            <div className="space-y-3">
                <p className="text-xs text-muted-foreground">{answer.detail}</p>
                {items}
                <div className="flex flex-wrap items-center gap-2">{actions}</div>
                {form}
            </div>
        </RailCard>
    );
}
