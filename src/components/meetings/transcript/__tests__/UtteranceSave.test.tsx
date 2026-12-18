import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import type { Utterance } from '@prisma/client';
import UtteranceC from '../Utterance';
import { TooltipProvider } from '@/components/ui/tooltip';
import { editUtterance, updateUtteranceTimestamps } from '@/lib/db/utterance';
import { toast } from '@/hooks/use-toast';

const mockUpdateUtterance = jest.fn();

jest.mock('../FindReplaceContext', () => ({ useUtteranceMatches: () => ({ matches: [], activeIndex: 0 }) }));
jest.mock('@/hooks/useLocalizeText', () => ({ useLocalizeText: () => (text: string) => text }));
jest.mock('../../VideoProvider', () => ({
    useVideoActions: () => ({ currentTimeRef: { current: 0 }, seekToWithoutScroll: jest.fn(), togglePlayPause: jest.fn(), seekTo: jest.fn() }),
}));
jest.mock('../../options/OptionsContext', () => ({
    useTranscriptOptions: () => ({ options: { editable: true, maxUtteranceDrift: 100, skipInterval: 5 } }),
}));
jest.mock('../../HighlightContext', () => ({ useHighlight: () => ({ editingHighlight: null, updateHighlightUtterances: jest.fn() }) }));
jest.mock('../../CouncilMeetingDataContext', () => ({
    useCouncilMeetingActions: () => ({ deleteUtterance: jest.fn(), updateUtterance: (...args: unknown[]) => mockUpdateUtterance(...args) }),
}));
jest.mock('../../EditingContext', () => ({ useEditing: () => ({ selectedUtteranceIds: new Set(), toggleSelection: jest.fn(), deselectUtterance: jest.fn() }) }));
jest.mock('@/components/sharing/ExcerptRangeHighlight', () => ({ useExcerptHighlighted: () => false }));
jest.mock('@/lib/db/utterance', () => ({ editUtterance: jest.fn(), updateUtteranceTimestamps: jest.fn() }));
jest.mock('@/hooks/use-toast', () => ({ toast: jest.fn() }));
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

const mockEditUtterance = editUtterance as jest.Mock;
const mockUpdateTimestamps = updateUtteranceTimestamps as jest.Mock;

const utterance = {
    id: 'u-1', text: 'foo bar', startTimestamp: 0, endTimestamp: 5, drift: 0,
    speakerSegmentId: 's-1', lastModifiedBy: null,
} as unknown as Utterance;

function renderUtterance(u: Utterance = utterance) {
    return render(
        <TooltipProvider>
            <UtteranceC utterance={u} />
        </TooltipProvider>,
    );
}

/** The last clock button of the editor sets the end time to the video time, 0 in these tests. */
function setEndTimeToVideo() {
    const clocks = document.querySelectorAll('#u-1 button[type="button"]');
    fireEvent.click(clocks[clocks.length - 1]);
}

/** Opens the editor, replaces the text and presses Enter. */
function editAndSave(text: string) {
    fireEvent.click(document.getElementById('u-1')!);
    const editor = document.querySelector('textarea')!;
    fireEvent.change(editor, { target: { value: text } });
    fireEvent.keyDown(editor, { key: 'Enter' });
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

it('keeps the new text on screen when the save fails and marks it as not saved', async () => {
    mockEditUtterance.mockRejectedValue(new Error('offline'));
    renderUtterance();

    editAndSave('foo baz');

    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'failed'));
    expect(document.getElementById('u-1')?.textContent).toBe('foo baz ');
    expect(screen.getByText('editing.notSaved')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'editing.retry' })).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'toasts.editError' }));
    expect(mockUpdateUtterance).not.toHaveBeenCalled();
});

it('runs the same save again from Retry and clears the failure on success', async () => {
    mockEditUtterance.mockRejectedValueOnce(new Error('offline'));
    mockEditUtterance.mockResolvedValueOnce({ ...utterance, text: 'foo baz', lastModifiedBy: 'user' });
    renderUtterance();

    editAndSave('foo baz');
    await screen.findByRole('button', { name: 'editing.retry' });

    fireEvent.click(screen.getByRole('button', { name: 'editing.retry' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saved'));
    expect(mockEditUtterance).toHaveBeenCalledTimes(2);
    expect(mockEditUtterance).toHaveBeenLastCalledWith('u-1', 'foo baz');
    expect(mockUpdateUtterance).toHaveBeenCalledWith('s-1', 'u-1', { text: 'foo baz', lastModifiedBy: 'user', updatedAt: undefined });
    expect(screen.queryByText('editing.notSaved')).not.toBeInTheDocument();
});

it('shows a saving state until the server answers', async () => {
    let resolveSave: (value: Utterance) => void = () => {};
    mockEditUtterance.mockReturnValue(new Promise<Utterance>(resolve => { resolveSave = resolve; }));
    renderUtterance();

    editAndSave('foo baz');

    expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saving');
    await act(async () => { resolveSave({ ...utterance, text: 'foo baz', lastModifiedBy: 'user' }); });
    expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saved');
});

describe('two saves in flight', () => {
    function deferred() {
        let resolve: (value: Utterance) => void = () => {};
        let reject: (reason: Error) => void = () => {};
        const promise = new Promise<Utterance>((res, rej) => { resolve = res; reject = rej; });
        return { promise, resolve, reject };
    }

    it('ignores the answer of a save that a later save overtook', async () => {
        const first = deferred();
        const second = deferred();
        mockEditUtterance.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        renderUtterance();

        editAndSave('foo baz');
        editAndSave('foo qux');
        expect(mockEditUtterance).toHaveBeenNthCalledWith(2, 'u-1', 'foo qux');

        await act(async () => { first.resolve({ ...utterance, text: 'foo baz', lastModifiedBy: 'user' }); });
        expect(document.getElementById('u-1')?.textContent).toBe('foo qux ');
        expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saving');
        expect(mockUpdateUtterance).not.toHaveBeenCalled();

        await act(async () => { second.resolve({ ...utterance, text: 'foo qux', lastModifiedBy: 'user' }); });
        expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saved');
        expect(mockUpdateUtterance).toHaveBeenCalledTimes(1);
        expect(mockUpdateUtterance).toHaveBeenCalledWith('s-1', 'u-1', expect.objectContaining({ text: 'foo qux' }));
    });

    it('keeps the later text as not saved when the later save fails after the first one succeeded', async () => {
        const first = deferred();
        const second = deferred();
        mockEditUtterance.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        renderUtterance();

        editAndSave('foo baz');
        editAndSave('foo qux');
        await act(async () => { first.resolve({ ...utterance, text: 'foo baz', lastModifiedBy: 'user' }); });
        await act(async () => { second.reject(new Error('offline')); });

        expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'failed');
        expect(document.getElementById('u-1')?.textContent).toBe('foo qux ');
    });

    it('writes the timestamps of an overtaken save with the later save', async () => {
        const first = deferred();
        const second = deferred();
        mockEditUtterance.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        mockUpdateTimestamps.mockResolvedValue({ utterance: { ...utterance, text: 'foo qux', endTimestamp: 0, lastModifiedBy: 'user' } });
        renderUtterance();

        // The first save changes the end time; the second, started while the
        // first still runs, changes the text only.
        fireEvent.click(document.getElementById('u-1')!);
        setEndTimeToVideo();
        fireEvent.keyDown(document.querySelector('textarea')!, { key: 'Enter' });
        editAndSave('foo qux');

        await act(async () => { first.resolve({ ...utterance, text: 'foo bar', lastModifiedBy: 'user' }); });
        expect(mockUpdateTimestamps).not.toHaveBeenCalled();

        await act(async () => { second.resolve({ ...utterance, text: 'foo qux', lastModifiedBy: 'user' }); });
        expect(mockUpdateTimestamps).toHaveBeenCalledTimes(1);
        expect(mockUpdateTimestamps).toHaveBeenCalledWith('u-1', 0, 0);
        expect(mockUpdateUtterance).toHaveBeenCalledWith('s-1', 'u-1', expect.objectContaining({ text: 'foo qux', endTimestamp: 0 }));
        expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saved');
    });

    it('lets a failure of the overtaken save pass in silence', async () => {
        const first = deferred();
        const second = deferred();
        mockEditUtterance.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        renderUtterance();

        editAndSave('foo baz');
        editAndSave('foo qux');
        await act(async () => { first.reject(new Error('offline')); });

        expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saving');
        expect(toast).not.toHaveBeenCalled();

        await act(async () => { second.resolve({ ...utterance, text: 'foo qux', lastModifiedBy: 'user' }); });
        expect(screen.getByRole('status')).toHaveAttribute('data-save-status', 'saved');
    });
});

describe('leaving the editor', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        mockEditUtterance.mockResolvedValue({ ...utterance, text: 'foo baz', lastModifiedBy: 'user' });
    });
    afterEach(() => jest.useRealTimers());

    function openAndType(text: string) {
        fireEvent.click(document.getElementById('u-1')!);
        const editor = document.querySelector('textarea')!;
        fireEvent.change(editor, { target: { value: text } });
        return editor;
    }

    it('saves changed text when focus leaves for a click outside the editor', () => {
        renderUtterance();
        const editor = openAndType('foo baz');

        act(() => editor.blur());
        // The editor stays until the click lands, so the click opens the
        // utterance it was aimed at.
        expect(document.querySelector('textarea')).not.toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();

        fireEvent.click(document.body);

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
        expect(document.getElementById('u-1')?.textContent).toBe('foo baz ');
    });

    it('saves the text typed after the focus came back by keyboard', () => {
        renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);
        const editor = document.querySelector('textarea')!;

        // Focus leaves with nothing changed, comes back with Tab, the
        // reviewer types, and the click outside lands after that.
        act(() => editor.blur());
        act(() => editor.focus());
        fireEvent.change(editor, { target: { value: 'foo baz' } });
        act(() => editor.blur());
        fireEvent.click(document.body);

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
    });

    it('saves changed text after a short wait when focus leaves with no click', () => {
        renderUtterance();
        const editor = openAndType('foo baz');

        act(() => editor.blur());
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
    });

    it('commits when Tab leaves the last control of the editor box', () => {
        renderUtterance();
        const editor = openAndType('foo baz');
        const buttons = document.getElementById('u-1')!.querySelectorAll('button');
        const lastButton = buttons[buttons.length - 1];

        // Tab from the textarea to the first button: still inside the box.
        act(() => buttons[0].focus());
        act(() => { jest.advanceTimersByTime(400); });
        expect(document.querySelector('textarea')).not.toBeNull();

        // Tab out of the last button, onto the page.
        act(() => lastButton.focus());
        act(() => lastButton.blur());
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
        expect(editor).not.toBeInTheDocument();
    });

    it('stays open when a text field outside takes the focus with no click, as Cmd+F does', () => {
        const findInput = document.createElement('input');
        document.body.appendChild(findInput);
        renderUtterance();
        const editor = openAndType('foo baz');

        act(() => findInput.focus());
        expect(document.activeElement).toBe(findInput);
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).not.toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();

        // A click on the page later still commits.
        fireEvent.click(document.body);
        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
        findInput.remove();
    });

    it('cancels the pending commit on a click back into the editor box', () => {
        renderUtterance();
        const editor = openAndType('foo baz');

        act(() => editor.blur());
        fireEvent.click(editor);
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).not.toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('closes without a save when nothing changed', () => {
        renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);

        act(() => document.querySelector('textarea')!.blur());
        fireEvent.click(document.body);

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('does not commit when focus moves to a control inside the editor', () => {
        renderUtterance();
        const editor = openAndType('foo baz');
        const insideButton = document.getElementById('u-1')!.querySelector('button')!;

        act(() => insideButton.focus());
        expect(document.activeElement).toBe(insideButton);
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).not.toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('does not commit on a pointer press inside the editor that gives no relatedTarget', () => {
        renderUtterance();
        const editor = openAndType('foo baz');
        const clockButton = document.getElementById('u-1')!.querySelectorAll('button')[2];

        // Safari: the button takes no focus, the textarea blurs to the body.
        fireEvent.pointerDown(clockButton);
        act(() => editor.blur());
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).not.toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('commits on a click outside after a press inside, with no timer between them', () => {
        renderUtterance();
        const editor = openAndType('foo baz');
        const clockButton = document.getElementById('u-1')!.querySelectorAll('button')[2];

        fireEvent.pointerDown(clockButton);
        fireEvent.pointerUp(clockButton);
        fireEvent.pointerDown(document.body);
        act(() => editor.blur());
        fireEvent.click(document.body);

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
    });

    it('commits after a short wait when Tab follows a click inside the editor', () => {
        renderUtterance();
        const editor = openAndType('foo baz');

        fireEvent.pointerDown(editor);
        fireEvent.pointerUp(editor);
        act(() => editor.blur());
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).toBeNull();
        expect(mockEditUtterance).toHaveBeenCalledWith('u-1', 'foo baz');
    });

    it('does not commit when the window loses focus', () => {
        renderUtterance();
        const editor = openAndType('foo baz');
        editor.focus();

        // The browser blurs the element but keeps it active.
        fireEvent.blur(editor, { relatedTarget: null });
        expect(document.activeElement).toBe(editor);
        act(() => { jest.advanceTimersByTime(400); });

        expect(document.querySelector('textarea')).not.toBeNull();
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('does not run a second commit after Enter closed the editor', () => {
        renderUtterance();
        const editor = openAndType('foo baz');

        fireEvent.keyDown(editor, { key: 'Enter' });
        act(() => editor.blur());
        fireEvent.click(document.body);
        act(() => { jest.advanceTimersByTime(400); });

        expect(mockEditUtterance).toHaveBeenCalledTimes(1);
    });
});

describe('Escape with changed text', () => {
    const confirm = jest.fn<boolean, [string?]>();
    beforeEach(() => { window.confirm = confirm; });

    it('asks before it discards and keeps the editor open on a declined confirm', () => {
        confirm.mockReturnValue(false);
        renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);
        const editor = document.querySelector('textarea')!;
        fireEvent.change(editor, { target: { value: 'foo baz' } });

        fireEvent.keyDown(editor, { key: 'Escape' });

        expect(confirm).toHaveBeenCalledWith('editing.discardConfirm');
        expect(document.querySelector('textarea')).toHaveValue('foo baz');
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('discards on an accepted confirm', () => {
        confirm.mockReturnValue(true);
        renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);
        const editor = document.querySelector('textarea')!;
        fireEvent.change(editor, { target: { value: 'foo baz' } });

        fireEvent.keyDown(editor, { key: 'Escape' });

        expect(document.querySelector('textarea')).toBeNull();
        expect(document.getElementById('u-1')?.textContent).toBe('foo bar ');
        expect(mockEditUtterance).not.toHaveBeenCalled();
    });

    it('closes without a question when nothing changed', () => {
        renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);

        fireEvent.keyDown(document.querySelector('textarea')!, { key: 'Escape' });

        expect(confirm).not.toHaveBeenCalled();
        expect(document.querySelector('textarea')).toBeNull();
    });
});

describe('a new utterance prop while the editor is open', () => {
    function rerenderWith(rerender: ReturnType<typeof render>['rerender'], u: Utterance) {
        rerender(
            <TooltipProvider>
                <UtteranceC utterance={u} />
            </TooltipProvider>,
        );
    }

    it('keeps the text the reviewer typed', () => {
        const { rerender } = renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);
        fireEvent.change(document.querySelector('textarea')!, { target: { value: 'foo baz' } });

        rerenderWith(rerender, { ...utterance });

        expect(document.querySelector('textarea')).toHaveValue('foo baz');
    });

    it('shows the new text when the reviewer typed nothing yet', () => {
        const { rerender } = renderUtterance();
        fireEvent.click(document.getElementById('u-1')!);

        rerenderWith(rerender, { ...utterance, text: 'foo bar, by another reviewer' });

        expect(document.querySelector('textarea')).toHaveValue('foo bar, by another reviewer');
    });
});
