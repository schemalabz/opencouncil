"use client";

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { saveItemTitle, type MeetingEntryResult } from '@/lib/actions/meetingEntry';
import { callEntryAction } from './ItemEntryForm';

/**
 * The title alone of an item whose decision came from a document only. The
 * office cannot enter such an item, so `ItemEntryForm` does not open for it.
 */
export function ItemTitleForm({ cityId, meetingId, subject, onSaved, onCancel }: {
    cityId: string;
    meetingId: string;
    subject: { id: string; title: string };
    onSaved: (result: MeetingEntryResult<unknown> | null) => Promise<void>;
    onCancel: () => void;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const [title, setTitle] = useState(subject.title);
    const [busy, setBusy] = useState(false);
    const text = title.trim();

    return (
        <form
            className="space-y-3"
            onSubmit={async e => {
                e.preventDefault();
                setBusy(true);
                try {
                    await onSaved(await callEntryAction(() => saveItemTitle(cityId, meetingId, subject.id, text)));
                } finally {
                    setBusy(false);
                }
            }}
        >
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
                {t('titleLabel')}
                <Textarea rows={2} value={title} onChange={e => setTitle(e.target.value)} className="bg-background font-normal" />
            </label>
            <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{t('cancel')}</Button>
                <Button type="submit" disabled={busy || !text || text === subject.title.trim()}>
                    {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                    {t('save')}
                </Button>
            </div>
        </form>
    );
}
