"use client";

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AdminOnly } from '@/components/admin/AdminStrip';
import { BlockOutline } from '@/components/admin/document-templates/block-outline';
import { DocumentViewDialog, type DocumentView } from '@/components/admin/document-templates/document-view-dialog';
import { useCouncilMeetingData } from '@/components/meetings/CouncilMeetingDataContext';
import { getBlockLabels } from '@/lib/actions/documentTemplates';
import { labelText, type Label } from '@/lib/documents/block';
import { decodeBlockTypes, MINUTES_BLOCKS_HEADER, minutesDocxUrl } from '@/lib/export/download';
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
 * A superadmin also gets the list of the blocks of the template beside the
 * pages (#1131). The file of a superadmin has a mark at the start of each
 * block, and its answer has the types of the blocks in a header. So the list
 * and the marks are of one read of the template. A second request gives the
 * name of each type, which no template changes.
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
    const locale = useLocale();
    const [classified, setClassified] = useState(false);
    const [attempt, setAttempt] = useState(0);
    // Null while the server makes the file. `blocks`: the names for the list of a superadmin.
    const [answer, setAnswer] = useState<{ view: DocumentView; blocks: Label[] } | null>(null);
    const failed = t('minutes.previewError');
    const { cityId, id: meetingId } = meeting;
    const url = `${minutesDocxUrl(cityId, meetingId)}${isSuperAdmin ? '?marks=classification,blocks' : ''}`;

    useEffect(() => {
        if (!open) return;
        let current = true;
        const show = (view: DocumentView, blocks: Label[] = []) => { if (current) setAnswer({ view, blocks }); };
        Promise.all([fetch(url), isSuperAdmin ? getBlockLabels() : {}]).then(async ([response, labels]: [Response, Record<string, Label>]) => {
            // The server read the request and said no: the same request gets the same answer
            if (!response.ok) return show({ status: 'failed', message: failed, canRetry: response.status >= 500 });
            const types = decodeBlockTypes(response.headers.get(MINUTES_BLOCKS_HEADER));
            // A block that the platform has no more: its type is its name
            show({ status: 'ready', file: await response.blob() }, types.map(type => labels[type] ?? { el: type, en: type }));
        }).catch(() => show({ status: 'failed', message: failed, canRetry: true }));

        return () => {
            current = false;
            setAnswer(null);
        };
    }, [open, url, isSuperAdmin, attempt, failed]);

    return (
        <DocumentViewDialog
            view={open ? answer?.view ?? { status: 'loading' } : null}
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
            outline={isSuperAdmin ? pages => (
                <AdminOnly label={tCommon('adminOnly')}>
                    <BlockOutline
                        pages={pages}
                        blockNames={(answer?.blocks ?? []).map(label => labelText(label, locale))}
                        className="rounded-lg bg-background p-2"
                    />
                </AdminOnly>
            ) : undefined}
            onClose={() => onOpenChange(false)}
            onRetry={() => setAttempt(count => count + 1)}
        />
    );
}
