"use client";

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { setDecisionsTableProtocolNumber, type MeetingEntryResult } from '@/lib/actions/meetingEntry';
import { callEntryAction } from './ItemEntryForm';

type OnChanged = (result: MeetingEntryResult<unknown>) => Promise<void>;

function useReport(onChanged: OnChanged) {
    const t = useTranslations('admin.decisionsPage.entry');
    const { toast } = useToast();
    return async (call: () => Promise<MeetingEntryResult<unknown>>) => {
        const result = await callEntryAction(call);
        if (!result?.ok) {
            toast({ title: t('saveFailed'), description: result ? t(`errors.${result.code}`) : undefined, variant: 'destructive' });
            return false;
        }
        await onChanged(result);
        return true;
    };
}

/** The protocol number the office gives the Πίνακας, above the download of the table; and how many items still wait for a decision number. */
export function ProtocolNumberField({ cityId, meetingId, value, missingNumbers, onChanged }: {
    cityId: string;
    meetingId: string;
    value: string | null;
    missingNumbers: number;
    onChanged: OnChanged;
}) {
    const t = useTranslations('admin.decisionsPage.entry');
    const report = useReport(onChanged);
    /** The text of the person that is not stored yet; null while the field shows the stored value. */
    const [draft, setDraft] = useState<string | null>(null);
    const text = draft ?? value ?? '';
    const saving = useRef(false);
    /** The text that the person asked to save during a save: it goes next. */
    const next = useRef<string | null>(null);
    const save = async () => {
        next.current = text;
        if (saving.current) return;
        saving.current = true;
        let stored = value ?? '';
        try {
            while (next.current !== null) {
                const sent: string = next.current;
                next.current = null;
                if (sent.trim() !== stored) {
                    if (!await report(() => setDecisionsTableProtocolNumber(cityId, meetingId, sent))) break;
                    stored = sent.trim();
                }
                setDraft(current => (current === sent ? null : current));
            }
        } finally {
            saving.current = false;
        }
    };
    return (
        <div className="mb-3 space-y-2">
            <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                {t('protocolLabel')}
                <Input
                    value={text}
                    placeholder={t('protocolPlaceholder')}
                    onChange={e => setDraft(e.target.value)}
                    onBlur={() => { void save(); }}
                    onKeyDown={e => { if (e.key === 'Enter') void save(); }}
                    className="h-9 text-sm text-foreground"
                />
            </label>
            <p className="text-xs text-muted-foreground">{t('numbersMissing', { missing: missingNumbers })}</p>
        </div>
    );
}
