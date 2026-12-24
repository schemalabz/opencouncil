import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { TaskStatus } from '@prisma/client';
import { NextIntlClientProvider } from 'next-intl';
import { TaskStatusComponent } from './TaskStatus';
import el from '../../../../messages/el/admin.json';
import en from '../../../../messages/en/admin.json';
import fr from '../../../../messages/fr/admin.json';
import sr from '../../../../messages/sr/admin.json';

jest.mock('@/lib/actions/tasks', () => ({ processTaskResponse: jest.fn(), cancelTask: jest.fn() }));
jest.mock('@/components/RelativeTime', () => ({ RelativeTime: () => <span>now</span> }));

const catalogs = { el, en, fr, sr };
const sentences = {
    el: 'Αν τη διαγράψετε, η απομαγνητοφώνηση μπορεί να ξεκινήσει ξανά αυτόματα.',
    en: 'If you delete it, the transcription can start again automatically.',
    fr: 'Si vous la supprimez, la transcription peut redémarrer automatiquement.',
    sr: 'Ако га обришете, транскрипција може поново да се покрене аутоматски.',
};
type Locale = keyof typeof catalogs;

function openDeleteDialog(type: string, status: string, locale: Locale = 'en') {
    const task: TaskStatus = { id: 'task', type, status, stage: null, percentComplete: null, version: 6,
        createdAt: new Date(0), updatedAt: new Date(0), cityId: 'city', councilMeetingId: 'meeting',
        requestBody: '{}', responseBody: null, failureReason: null };
    const onDelete = jest.fn();
    const { confirm } = catalogs[locale].taskStatus.deleteDialog;
    render(
        <NextIntlClientProvider locale={locale} messages={{ admin: catalogs[locale] }} timeZone="UTC">
            <TaskStatusComponent task={task} onDelete={onDelete} />
        </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: confirm }));
    const dialog = screen.getByRole('dialog');
    return { dialog, onDelete, confirm: () => fireEvent.click(within(dialog).getByRole('button', { name: confirm })) };
}

describe('the delete dialog of a task', () => {
    it.each(Object.keys(catalogs) as Locale[])('says that a cancelled transcription can start again (%s)', (locale) => {
        const { dialog, onDelete, confirm } = openDeleteDialog('transcribe', 'cancelled', locale);
        expect(dialog).toHaveTextContent(sentences[locale]);
        confirm();
        expect(onDelete).toHaveBeenCalledWith('task');
    });

    it.each([
        ['transcribe', 'failed'],
        ['transcribe', 'succeeded'],
        ['pollDecisions', 'cancelled'],
        ['summarize', 'cancelled'],
        ['aRemovedTaskType', 'cancelled'],
    ])('does not say so for %s, %s', (type, status) => {
        const { dialog, onDelete, confirm } = openDeleteDialog(type, status);
        expect(dialog).toHaveTextContent(en.taskStatus.deleteDialog.warning);
        expect(dialog).not.toHaveTextContent(sentences.en);
        confirm();
        expect(onDelete).toHaveBeenCalledWith('task');
    });
});
