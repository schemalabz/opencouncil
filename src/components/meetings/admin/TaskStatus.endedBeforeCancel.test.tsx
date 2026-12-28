import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TaskStatus } from '@prisma/client';
import { NextIntlClientProvider } from 'next-intl';
import TaskList from './TaskList';
import el from '../../../../messages/el/admin.json';
import en from '../../../../messages/en/admin.json';
import fr from '../../../../messages/fr/admin.json';
import sr from '../../../../messages/sr/admin.json';

const mockCancelTask = jest.fn();
const mockToast = jest.fn();
jest.mock('@/lib/actions/tasks', () => ({ processTaskResponse: jest.fn(), cancelTask: (...args: unknown[]) => mockCancelTask(...args) }));
jest.mock('@/hooks/use-toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@/components/RelativeTime', () => ({ RelativeTime: () => <span>now</span> }));

const catalogs = { el, en, fr, sr };
type Locale = keyof typeof catalogs;
const sentences: Record<Locale, { ended: string; unavailable: string }> = {
    el: { ended: 'Η εργασία τελείωσε πριν από την ακύρωση.', unavailable: 'Ο task server δεν επιβεβαίωσε το αίτημα. Δοκιμάστε ξανά.' },
    en: { ended: 'The task ended before the cancel.', unavailable: 'The task server did not confirm the request. Try again.' },
    fr: { ended: "La tâche s'est terminée avant l'annulation.", unavailable: "Le serveur de tâches n'a pas confirmé la demande. Réessayez." },
    sr: { ended: 'Задатак се завршио пре отказивања.', unavailable: 'Сервер задатака није потврдио захтев. Покушајте поново.' },
};
const locales = Object.keys(catalogs) as Locale[];

const running: TaskStatus = { id: 'task', type: 'transcribe', status: 'pending', stage: 'transcribing', percentComplete: 40,
    version: 6, createdAt: new Date(0), updatedAt: new Date(0), cityId: 'city', councilMeetingId: 'meeting',
    requestBody: '{}', responseBody: null, failureReason: null };

const mockFetch = jest.fn();
const realFetch = global.fetch;
/** What the task's own route answers once the card is gone. */
const stored = (status: string) => mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'task', status }) });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });

function openCancelDialog(locale: Locale = 'en') {
    const { cancelTask, cancelDialog } = catalogs[locale].taskStatus;
    const list = (tasks: TaskStatus[]) => (
        <NextIntlClientProvider locale={locale} messages={{ admin: catalogs[locale] }} timeZone="UTC">
            <TaskList tasks={tasks} onDelete={jest.fn()} isLoading={false} />
        </NextIntlClientProvider>
    );
    const view = render(list([running]));
    fireEvent.click(screen.getByRole('button', { name: cancelTask }));
    return {
        poll: (...tasks: TaskStatus[]) => view.rerender(list(tasks)),
        leavePage: view.unmount,
        keepRunning: () => fireEvent.click(screen.getByRole('button', { name: cancelDialog.keepRunning })),
        confirm: () => {
            fireEvent.change(screen.getByRole('textbox'), { target: { value: 'transcribe' } });
            fireEvent.click(screen.getByRole('button', { name: cancelDialog.confirm }));
        },
    };
}

/** A cancel request that stays open until the test answers it. */
function pendingCancel() {
    let answer: (outcome: string) => void = () => {};
    mockCancelTask.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    return (outcome: string) => act(async () => answer(outcome));
}

const expectOneToast = (locale: Locale = 'en') => {
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({ title: sentences[locale].ended });
};

beforeEach(() => {
    jest.resetAllMocks();
    global.fetch = mockFetch as never;
    stored('pending');
});
afterAll(() => { global.fetch = realFetch; });

describe('a task that ends before the cancel', () => {
    it.each(locales)('is told when it ends while the dialog is open (%s)', async (locale) => {
        const { poll } = openCancelDialog(locale);
        poll({ ...running, status: 'succeeded' });
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        expectOneToast(locale);
    });

    it('is told once when its result arrives first and it leaves the list later', async () => {
        stored('succeeded');
        const { poll } = openCancelDialog();
        poll({ ...running, responseBody: '{}' });
        poll({ ...running, responseBody: '{}', status: 'succeeded' });
        poll();
        await settle();
        expectOneToast();
    });

    it.each([
        ['the last card', []],
        ['one card of several', [{ ...running, id: 'other' }]],
    ])('is told when the list removes %s while the dialog is open', async (_label, rest) => {
        stored('failed');
        const { poll } = openCancelDialog();
        poll(...rest);
        await waitFor(() => expect(mockToast).toHaveBeenCalled());
        await settle();
        expectOneToast();
        expect(mockFetch).toHaveBeenCalledWith('/api/cities/city/meetings/meeting/taskStatuses/task', expect.anything());
    });

    it('is told when the cancel answers that it is not running', async () => {
        mockCancelTask.mockResolvedValue('notRunning');
        const { confirm, poll } = openCancelDialog();
        confirm();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        poll({ ...running, status: 'succeeded' });
        await settle();
        expectOneToast();
    });

    it.each(['notRunning', 'unavailable'])('is told once when it ends during a request that answers %s', async (outcome) => {
        const answer = pendingCancel();
        const { confirm, poll } = openCancelDialog();
        confirm();
        poll({ ...running, status: 'succeeded' });
        await settle();
        expect(mockToast).not.toHaveBeenCalled();
        await answer(outcome);
        expectOneToast();
    });

    it.each(['notRunning', 'unavailable'])('is told once when its card goes during a request that answers %s', async (outcome) => {
        stored('succeeded');
        const answer = pendingCancel();
        const { confirm, poll } = openCancelDialog();
        confirm();
        poll();
        await settle();
        expect(mockToast).not.toHaveBeenCalled();
        await answer(outcome);
        await settle();
        expectOneToast();
    });
});

describe('no message', () => {
    afterEach(async () => {
        await settle();
        expect(mockToast).not.toHaveBeenCalled();
    });

    it('when the admin closed the dialog', async () => {
        stored('succeeded');
        const { keepRunning, poll } = openCancelDialog();
        keepRunning();
        await settle();
        poll({ ...running, status: 'succeeded' });
        poll();
    });

    it('when the admin leaves the page and the task still runs', () => {
        stored('pending');
        openCancelDialog().leavePage();
    });

    it.each(['cancelling', 'cancelled'])('when the cancel was accepted (%s)', async (outcome) => {
        stored('cancelled');
        mockCancelTask.mockResolvedValue(outcome);
        const { confirm, poll } = openCancelDialog();
        confirm();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        poll({ ...running, status: 'cancelled' });
        poll();
    });

    it('when another person cancelled it, whatever the list shows first', async () => {
        stored('cancelled');
        const { poll } = openCancelDialog();
        poll({ ...running, stage: 'cancelling' });
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        poll({ ...running, status: 'cancelled', stage: null });
    });

    it('when it ended as cancelled in one step', () => {
        openCancelDialog().poll({ ...running, status: 'cancelled', stage: null });
    });

    it('when its card goes because it ended as cancelled', () => {
        stored('cancelled');
        openCancelDialog().poll();
    });
});

it.each(locales)('does not say that nothing changed when the task server gave no answer (%s)', async (locale) => {
    mockCancelTask.mockResolvedValue('unavailable');
    openCancelDialog(locale).confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(sentences[locale].unavailable);
    expect(mockToast).not.toHaveBeenCalled();
});
