import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { TaskStatus } from '@prisma/client';
import { TaskStatusComponent } from './TaskStatus';
import { encodeMediaFailureResponse } from '@/lib/tasks/taskResponse';

jest.mock('next-intl', () => ({
    useTranslations: () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
const mockCancelTask = jest.fn();
jest.mock('@/lib/actions/tasks', () => ({ processTaskResponse: jest.fn(), cancelTask: (...args: unknown[]) => mockCancelTask(...args) }));
jest.mock('@/components/RelativeTime', () => ({ RelativeTime: () => <span>now</span> }));
jest.mock('@/components/ui/json-metadata-dialog', () => ({ JsonMetadataDialog: () => null }));
jest.mock('framer-motion', () => ({
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: { div: ({ children }: { children: React.ReactNode }) => <div>{children}</div> },
}));

it.each([
    [encodeMediaFailureResponse({ reason: 'error', retryable: true }), true],
    [null, true],
    ['legacy error prose', false],
    [JSON.stringify({ source: { kind: 'file' }, transcript: {} }), false],
])('blocks replay for failure metadata or absent results: %s', (responseBody, disabled) => {
    const task: TaskStatus = { id: 'task', type: 'transcribe', status: 'failed', stage: null, percentComplete: null,
        version: 6, createdAt: new Date(), updatedAt: new Date(), cityId: 'city', councilMeetingId: 'meeting',
        requestBody: '{}', responseBody, failureReason: 'Source failed' };
    const { container } = render(<TaskStatusComponent task={task} onDelete={jest.fn()} />);
    fireEvent.click(screen.getByText('transcribe'));
    const button = container.querySelector('.lucide-refresh-cw')?.closest('button');
    expect(button).toBeTruthy();
    if (disabled) expect(button).toBeDisabled();
    else expect(button).toBeEnabled();
});


it('does not add transcript parsing for task replay controls', () => {
    const responseBody = JSON.stringify({ transcript: 'x'.repeat(500_000) });
    const task: TaskStatus = { id: 'large-task', type: 'transcribe', status: 'failed', stage: null,
        percentComplete: null, version: 6, createdAt: new Date(), updatedAt: new Date(), cityId: 'city',
        councilMeetingId: 'meeting', requestBody: '{}', responseBody, failureReason: 'Import failed' };
    const parse = jest.spyOn(JSON, 'parse');
    try {
        render(<TaskStatusComponent task={task} onDelete={jest.fn()} />);
        fireEvent.click(screen.getByText('transcribe'));
        expect(parse.mock.calls.filter(([body]) => body === responseBody))
            .toHaveLength(parse.mock.calls.filter(([body]) => body === task.requestBody).length);
    } finally {
        parse.mockRestore();
    }
});

describe('cancel and delete', () => {
    const running: TaskStatus = { id: 'task', type: 'transcribe', status: 'pending', stage: 'transcribing', percentComplete: 40,
        version: 6, createdAt: new Date(0), updatedAt: new Date(0), cityId: 'city', councilMeetingId: 'meeting',
        requestBody: '{}', responseBody: null, failureReason: null };
    const deleteButton = () => screen.queryByRole('button', { name: 'deleteDialog.confirm' });
    const cancelButton = () => screen.queryByRole('button', { name: 'cancelTask' });
    const open = (task: TaskStatus, onDelete: jest.Mock | undefined = jest.fn()) => {
        const view = render(<TaskStatusComponent task={task} onDelete={onDelete} />);
        fireEvent.click(screen.getByText('transcribe'));
        return view;
    };

    beforeEach(() => mockCancelTask.mockReset());

    it('offers a cancel in place of the delete for a running task, without opening the card', () => {
        render(<TaskStatusComponent task={running} onDelete={jest.fn()} />);
        expect(deleteButton()).toBeNull();
        fireEvent.click(cancelButton()!);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'details', hidden: true })).toHaveAttribute('aria-expanded', 'false');
    });

    it('offers a delete and no cancel for an ended task', () => {
        open({ ...running, status: 'cancelled' });
        expect(deleteButton()).toBeInTheDocument();
        expect(cancelButton()).toBeNull();
    });

    it('offers neither while a result is being written, or to a reader without the right', () => {
        const { unmount } = open({ ...running, responseBody: '{}', updatedAt: new Date() });
        expect(deleteButton()).toBeNull();
        expect(cancelButton()).toBeNull();
        unmount();
        render(<TaskStatusComponent task={running} />);
        fireEvent.click(screen.getByText('transcribe'));
        expect(cancelButton()).toBeNull();
    });

    it('cancels only after the task type is typed, then reads as cancelling', async () => {
        mockCancelTask.mockResolvedValue('cancelling');
        open(running);
        fireEvent.click(cancelButton()!);
        const confirm = screen.getByRole('button', { name: 'confirm' });
        const input = screen.getByRole('textbox');
        fireEvent.change(input, { target: { value: 'summarize' } });
        expect(confirm).toBeDisabled();
        fireEvent.submit(input.closest('form')!);
        expect(mockCancelTask).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: 'transcribe' } });
        fireEvent.click(confirm);
        await waitFor(() => expect(screen.getByText('cancelling')).toBeInTheDocument());
        expect(mockCancelTask).toHaveBeenCalledWith('task');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(cancelButton()).toBeNull();
        expect(screen.getByText('checkCancel')).toBeInTheDocument();
    });

    it('keeps the dialog open with the reason when the request did not go through', async () => {
        mockCancelTask.mockResolvedValue('unavailable');
        open(running);
        fireEvent.click(cancelButton()!);
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'transcribe' } });
        fireEvent.click(screen.getByRole('button', { name: 'confirm' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('cancelErrors.unavailable');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('reads as cancelling from the stored stage, and can ask the task server again', async () => {
        mockCancelTask.mockResolvedValue('unavailable');
        open({ ...running, stage: 'cancelling' });
        expect(screen.getByText('cancelling')).toBeInTheDocument();
        expect(cancelButton()).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'checkCancel' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('cancelErrors.unavailable');
        expect(mockCancelTask).toHaveBeenCalledWith('task');
    });
});

describe('the step of a running task', () => {
    const step = 'Step 3 of 5: Speaker contributions (14 of 38 subjects)';
    const running: TaskStatus = { id: 'task', type: 'summarize', status: 'pending', stage: step, percentComplete: 36.8,
        version: 9, createdAt: new Date(0), updatedAt: new Date(0), cityId: 'city', councilMeetingId: 'meeting',
        requestBody: '{}', responseBody: null, failureReason: null };
    const card = (task: TaskStatus) => render(<TaskStatusComponent task={task} onDelete={jest.fn()} />);
    const open = () => fireEvent.click(screen.getByText('summarize'));

    it('stands in the closed row in place of the status', () => {
        card(running);
        expect(screen.getByText(step)).toBeInTheDocument();
        expect(screen.queryByText('pending')).toBeNull();
        expect(screen.queryByText('37%')).toBeNull();
    });

    it('moves into the open card, with its percent', () => {
        const { container } = card(running);
        open();
        expect(screen.getAllByText(step)).toHaveLength(1);
        expect(screen.getByText('37%')).toBeInTheDocument();
        expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    });

    it('shows its percent in the cancel dialog', () => {
        card(running);
        fireEvent.click(screen.getByRole('button', { name: 'cancelTask' }));
        expect(screen.getByRole('dialog')).toHaveTextContent('37%');
    });

    it('gives way to the cancel, with its percent', () => {
        const { container } = card({ ...running, stage: 'cancelling' });
        open();
        expect(screen.queryByText('37%')).toBeNull();
        expect(container.querySelector('[role="progressbar"]')).toBeNull();
    });

    it.each([0, null])('has no bar and no percent without a count: %s', (percentComplete) => {
        const { container } = card({ ...running, percentComplete });
        open();
        expect(screen.getByText(step)).toBeInTheDocument();
        expect(screen.queryByText('0%')).toBeNull();
        expect(container.querySelector('[role="progressbar"]')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'cancelTask' }));
        expect(screen.getByRole('dialog')).toHaveTextContent(step);
        expect(screen.getByRole('dialog')).not.toHaveTextContent('0%');
    });

    it('shows no percent of the last step while the result is written', () => {
        card({ ...running, stage: 'persisting results', responseBody: '{}', percentComplete: 100 });
        open();
        expect(screen.getByText('persisting results')).toBeInTheDocument();
        expect(screen.queryByText('100%')).toBeNull();
    });

    it('keeps the status for a task with no step yet, and for an ended task', () => {
        const { unmount } = card({ ...running, stage: null, percentComplete: null });
        expect(screen.getByText('pending')).toBeInTheDocument();
        unmount();
        card({ ...running, status: 'succeeded' });
        expect(screen.getByText('succeeded')).toBeInTheDocument();
        expect(screen.queryByText(step)).toBeNull();
    });
});
