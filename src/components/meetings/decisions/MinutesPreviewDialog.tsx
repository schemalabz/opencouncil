"use client";

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AdminOnly } from '@/components/admin/AdminStrip';
import { DocumentViewDialog, type DocumentView } from '@/components/admin/document-templates/document-view-dialog';
import { useCouncilMeetingData } from '@/components/meetings/CouncilMeetingDataContext';
import { minutesDocxUrl } from '@/lib/export/download';
import { meetingLabel } from '@/lib/meetingName';
import { ClassificationLegend } from './ClassificationLegend';

const legend = (pages: HTMLElement) => <ClassificationLegend pages={pages} />;

/**
 * The minutes of the meeting in a window: the DOCX file that the export saves,
 * from the same address, so the window shows the document template of the body
 * (#1132). Each time the window opens it asks the server again, because the
 * page changes what the minutes print.
 * A superadmin can see the classification of the transcript. The file of a
 * superadmin has a mark on each speech, which prints nothing, and the control
 * shows the marks. So the control asks for no second file and keeps the place
 * of the reader in the pages.
 * The window has no button to save the file: the minutes card has the export,
 * and the file of a superadmin holds the marks.
 */
export function MinutesPreviewDialog({ open, onOpenChange, isSuperAdmin }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** No default: each caller says if the reader is a superadmin. */
    isSuperAdmin: boolean;
}) {
    const { meeting, city } = useCouncilMeetingData();
    const t = useTranslations('admin.adminActions');
    const tPage = useTranslations('admin.decisionsPage');
    const tCommon = useTranslations('Common');
    const [classified, setClassified] = useState(false);
    const [attempt, setAttempt] = useState(0);
    // Null while the server makes the file
    const [answer, setAnswer] = useState<DocumentView | null>(null);
    const failed = t('minutes.previewError');
    const url = `${minutesDocxUrl(meeting.cityId, meeting.id)}${isSuperAdmin ? '?marks=classification' : ''}`;

    useEffect(() => {
        if (!open) return;
        let current = true;
        const show = (view: DocumentView) => { if (current) setAnswer(view); };
        fetch(url).then(async response => {
            // The server read the request and said no: the same request gets the same answer
            if (!response.ok) return show({ status: 'failed', message: failed, canRetry: response.status >= 500 });
            show({ status: 'ready', file: await response.blob() });
        }).catch(() => show({ status: 'failed', message: failed, canRetry: true }));

        return () => {
            current = false;
            setAnswer(null);
        };
    }, [open, url, attempt, failed]);

    return (
        <DocumentViewDialog
            view={open ? answer ?? { status: 'loading' } : null}
            title={t('minutes.title')}
            description={meetingLabel(meeting, 'el', city.timezone)}
            unreadable={failed}
            control={isSuperAdmin && (
                <AdminOnly label={tCommon('adminOnly')} className="shrink-0">
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-background px-2 py-1 text-xs text-muted-foreground">
                        <input type="checkbox" checked={classified} onChange={event => setClassified(event.target.checked)} />
                        {tPage('debugClassification')}
                    </label>
                </AdminOnly>
            )}
            tools={classified ? legend : undefined}
            onClose={() => onOpenChange(false)}
            onRetry={() => setAttempt(count => count + 1)}
        />
    );
}
