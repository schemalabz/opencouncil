import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import type { Utterance } from '@prisma/client';
import UtteranceC from '../Utterance';
import { TooltipProvider } from '@/components/ui/tooltip';
import { editUtterance } from '@/lib/db/utterance';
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

const utterance = {
    id: 'u-1', text: 'foo bar', startTimestamp: 0, endTimestamp: 5, drift: 0,
    speakerSegmentId: 's-1', lastModifiedBy: null,
} as unknown as Utterance;

function renderUtterance() {
    return render(
        <TooltipProvider>
            <UtteranceC utterance={utterance} />
        </TooltipProvider>,
    );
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
    expect(mockUpdateUtterance).toHaveBeenCalledWith('s-1', 'u-1', { text: 'foo baz', lastModifiedBy: 'user' });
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
