"use client";
import { Utterance } from "@prisma/client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from 'next-intl';
import { useVideoActions } from "../VideoProvider";
import { useTranscriptOptions } from "../options/OptionsContext";
import { useHighlight } from "../HighlightContext";
import { editUtterance, updateUtteranceTimestamps } from "@/lib/db/utterance";
import { useCouncilMeetingActions } from "../CouncilMeetingDataContext";
import { Button } from "@/components/ui/button";
import { AlertCircle, Check, X, Trash2, Clock, Loader2, RotateCw } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useEditing } from "../EditingContext";
import { formatTimestamp } from "@/lib/formatters/time";
import { useLocalizeText } from "@/hooks/useLocalizeText";
import { captureScrollAnchor, restoreScrollAnchor } from "@/lib/utils/scrollAnchor";
import { useExcerptHighlighted } from '@/components/sharing/ExcerptRangeHighlight';
import { useUtteranceMatches } from "./FindReplaceContext";
import { displayMatchRange } from "@/lib/utils/findReplace";
import { unsavedEdits } from "./unsavedEdits";

/**
 * Resolve the character offset of a click within a text span.
 * The span has `user-select: none` (for range-selection UX), which can
 * block caret hit-testing. We temporarily lift it, measure, then restore.
 *
 * The hit-test APIs return an offset relative to the deepest text node at
 * the click coordinates. When find-and-replace highlights split the span
 * into interleaved text nodes and <mark> children, that node-relative
 * offset needs to be converted to an absolute offset by summing the
 * lengths of all preceding text nodes inside the span.
 */
function getCaretOffsetFromClick(e: React.MouseEvent, maxOffset: number): number {
    const target = e.currentTarget as HTMLElement;
    const prev = target.style.userSelect;
    target.style.userSelect = 'text';

    let node: Node | null = null;
    let nodeOffset = 0;
    // Firefox: caretPositionFromPoint, Chrome/Safari: caretRangeFromPoint
    // TODO: remove the `unknown` cast once we upgrade to TS 5.6+ (adds caretPositionFromPoint to DOM lib)
    if ('caretPositionFromPoint' in document) {
        const pos = (document as unknown as { caretPositionFromPoint(x: number, y: number): { offsetNode: Node; offset: number } | null })
            .caretPositionFromPoint(e.clientX, e.clientY);
        if (pos) { node = pos.offsetNode; nodeOffset = pos.offset; }
    } else if ('caretRangeFromPoint' in document) {
        const range = (document as unknown as { caretRangeFromPoint(x: number, y: number): Range | null })
            .caretRangeFromPoint(e.clientX, e.clientY);
        if (range) { node = range.startContainer; nodeOffset = range.startOffset; }
    }

    target.style.userSelect = prev;

    if (!node) return 0;

    // Sum the lengths of text nodes preceding the clicked one. When there
    // are no <mark> children, the only text node is the span's own and
    // this loop adds 0 — same behaviour as before.
    let absoluteOffset = nodeOffset;
    if (node !== target && target.contains(node)) {
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        let cumulative = 0;
        for (let current = walker.nextNode(); current; current = walker.nextNode()) {
            if (current === node) {
                absoluteOffset = cumulative + nodeOffset;
                break;
            }
            cumulative += (current as Text).length;
        }
    }

    return Math.min(absoluteOffset, maxOffset);
}

interface UtteranceProps {
    utterance: Utterance;
    onUpdate?: (updatedUtterance: Utterance) => void;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed';

/** One attempt to save the editor's content; Retry runs the same one again. */
type UtteranceChange = {
    text: string;
    startTimestamp: number;
    endTimestamp: number;
};

const SAVED_INDICATOR_MS = 1500;
// Focus that leaves the editor with no click behind it (Tab, a focus() call)
// commits after this long.
const LEAVE_COMMIT_MS = 300;

// A named function, so the component shows up by name in React's profiler
// measures; an anonymous memo body is logged under its nearest named ancestor.
const UtteranceC = React.memo(function UtteranceC({ utterance, onUpdate }: UtteranceProps) {
    const { currentTimeRef, seekToWithoutScroll, togglePlayPause, seekTo } = useVideoActions();
    const { options } = useTranscriptOptions();
    const { editingHighlight, updateHighlightUtterances } = useHighlight();
    // Stable actions context — see CouncilMeetingDataContext. With ~9K
    // utterances, anything that re-renders all of them defeats memoization.
    const { deleteUtterance, updateUtterance } = useCouncilMeetingActions();
    const { selectedUtteranceIds, toggleSelection, deselectUtterance } = useEditing();

    const clickOffsetRef = useRef<number | null>(null);
    const [isEditing, setIsEditing] = useState(false);
    // Whichever node currently stands for this utterance — the read-only span
    // or the editor box. Closing the editor swaps one for the other, which is
    // exactly the moment the browser loses its own scroll anchor (#367).
    const rootRef = useRef<HTMLElement | null>(null);
    const setRootRef = useCallback((el: HTMLElement | null) => { rootRef.current = el; }, []);
    const [localUtterance, setLocalUtterance] = useState(utterance);
    const [editedText, setEditedText] = useState(utterance.text);
    const [editedStartTime, setEditedStartTime] = useState(utterance.startTimestamp);
    const [editedEndTime, setEditedEndTime] = useState(utterance.endTimestamp);
    // The state of the last save. The text on screen is the reviewer's text
    // from the moment the editor closes; `failed` marks it as not on the
    // server, until Retry or a later save succeeds.
    const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
    const saveStatusRef = useRef(saveStatus);
    saveStatusRef.current = saveStatus;
    const lastChangeRef = useRef<UtteranceChange | null>(null);
    const localUtteranceRef = useRef(localUtterance);
    localUtteranceRef.current = localUtterance;
    // The timestamps the server holds. A save compares against these, not
    // against the ones on screen: a save that a later one overtook never
    // wrote its timestamps, and the screen already shows them.
    const savedTimesRef = useRef({ start: utterance.startTimestamp, end: utterance.endTimestamp });
    // Counts the saves of this utterance. A save that a later one overtook
    // writes nothing when it lands: the later save owns the text on screen,
    // the store and the save state.
    const saveSeqRef = useRef(0);
    // Set while the editor box is in the DOM, cleared before it leaves: a blur
    // that the removal itself fires must not start a second commit.
    const editorOpenRef = useRef(false);
    // Set from a pointer press inside the editor box to its release. On Safari
    // and on Firefox for macOS a click gives a button no focus, so the blur of
    // the textarea then carries no relatedTarget to check against the box.
    const pointerInsideRef = useRef(false);
    // Set while window.confirm is open: the browser may blur the textarea for
    // its own dialog, and that is no reason to save.
    const confirmingRef = useRef(false);
    const cancelLeaveRef = useRef<(() => void) | null>(null);
    // The commit on leave runs the handleEdit of the render in which it fires,
    // not of the render in which the focus left: the reviewer may have typed
    // more in between.
    const handleEditRef = useRef<() => Promise<void>>(async () => {});
    const t = useTranslations('transcript.utterance');
    const localize = useLocalizeText();
    const excerptHighlighted = useExcerptHighlighted(localUtterance.id);

    // Check if selected in Editing Context
    const isSelected = selectedUtteranceIds.has(localUtterance.id);

    // Find & Replace highlights. Subscribed per-utterance so unrelated
    // utterances don't re-render on every keystroke in the search box.
    const { matches: findMatches, activeIndex: activeMatchIndex } = useUtteranceMatches(localUtterance.id);

    // Update local state when prop changes. A save that is still running or
    // that failed keeps the reviewer's text: the prop holds the server's old
    // text, and a success writes the new text back into the context itself.
    // An open editor keeps each field the reviewer changed: the refresh after
    // mount lands while they type.
    useEffect(() => {
        if (saveStatusRef.current === 'saving' || saveStatusRef.current === 'failed') return;
        const open = editorOpenRef.current;
        const before = localUtteranceRef.current;
        savedTimesRef.current = { start: utterance.startTimestamp, end: utterance.endTimestamp };
        setLocalUtterance(utterance);
        setEditedText(prev => open && prev !== before.text ? prev : utterance.text);
        setEditedStartTime(prev => open && prev !== before.startTimestamp ? prev : utterance.startTimestamp);
        setEditedEndTime(prev => open && prev !== before.endTimestamp ? prev : utterance.endTimestamp);
    }, [utterance]);

    useEffect(() => {
        if (saveStatus !== 'saved') return;
        const timer = setTimeout(() => setSaveStatus('idle'), SAVED_INDICATOR_MS);
        return () => clearTimeout(timer);
    }, [saveStatus]);

    // The flag of a press inside the editor box drops on the release of that
    // press, and again at the start of the next press, before the box's own
    // capture handler raises it: the document's capture listener runs first.
    // A timer would do, but a background page may hold a timer for seconds.
    useEffect(() => {
        if (!isEditing) return;
        const drop = () => { pointerInsideRef.current = false; };
        document.addEventListener('pointerdown', drop, true);
        document.addEventListener('pointerup', drop, true);
        return () => {
            document.removeEventListener('pointerdown', drop, true);
            document.removeEventListener('pointerup', drop, true);
        };
    }, [isEditing]);

    // An unmounted utterance can show no failed state, so it holds no exit
    // guard either; a commit that waits for a click has no editor to close.
    useEffect(() => () => {
        unsavedEdits.clear(utterance.id);
        cancelLeaveRef.current?.();
    }, [utterance.id]);

    // Check if this utterance is highlighted in the current editing highlight
    const isHighlighted = editingHighlight?.highlightedUtterances.some(hu => hu.utteranceId === localUtterance.id) || false;

    const isTaskModified = localUtterance.lastModifiedBy === 'task' && options.editable && !editingHighlight;
    const isUserModified = localUtterance.lastModifiedBy && localUtterance.lastModifiedBy !== 'task' && options.editable && !editingHighlight;
    const isUncertain = localUtterance.uncertain && options.editable && !editingHighlight;

    const className = cn(
        "cursor-pointer hover:bg-accent utterance transcript-text transition-colors duration-100",
        {
            "font-semibold": isSelected,
            "font-bold underline": isHighlighted,
            "underline decoration-blue-500 decoration-2": isTaskModified,
            "decoration-green-500 underline decoration-2": isUserModified,
            "text-red-500 font-bold": isUncertain,
            "underline decoration-red-500 decoration-wavy decoration-2 bg-red-50": saveStatus === 'failed',
        }
    );

    const handleClick = (e: React.MouseEvent) => {
        // Finishing a native text selection must not seek or open the editor.
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey && window.getSelection()?.toString()) return;
        // Shift-click extends the browser's native text selection in
        // addition to firing onClick. In modes where shift/ctrl/meta mean
        // "extend the utterance range", clear that parallel text selection
        // so the user only sees the app's selection state.
        const isModifiedClick = e.shiftKey || e.ctrlKey || e.metaKey;
        if (isModifiedClick && (editingHighlight || options.editable)) {
            window.getSelection()?.removeAllRanges();
        }
        // If we're in highlight editing mode, handle highlight toggling and seek to utterance
        if (editingHighlight) {
            // Pass shift modifier for range selection
            updateHighlightUtterances(
                localUtterance.id,
                isHighlighted ? 'remove' : 'add',
                { shift: e.shiftKey }
            );
            // Seek to the utterance timestamp so user can easily play and listen to what they highlighted
            seekToWithoutScroll(localUtterance.startTimestamp);
        } else if (options.editable) {
            // Editing Mode: Handle Selection Logic
            // Prevent text editing if modifiers are present (intent is selection)
            if (e.shiftKey || e.ctrlKey || e.metaKey) {
                toggleSelection(localUtterance.id, {
                    shift: e.shiftKey,
                    ctrl: e.ctrlKey || e.metaKey
                });
            } else {
                // Click on a selected or an unselected utterance: seek and edit
                clickOffsetRef.current = getCaretOffsetFromClick(e, editedText.length);
                editorOpenRef.current = true;
                setIsEditing(true);
                seekToWithoutScroll(localUtterance.startTimestamp);
            }
        } else {
            seekToWithoutScroll(localUtterance.startTimestamp);
        }
    };

    /**
     * Closing the editor collapses a block-level box back into the running text
     * of the segment. Commit that synchronously, between two measurements, so
     * the reader keeps their place through the reflow (#367). `commit` carries
     * any state the caller wants applied in the same pass.
     */
    const closeEditor = (commit?: () => void) => {
        editorOpenRef.current = false;
        cancelLeaveRef.current?.();
        const anchor = captureScrollAnchor(rootRef.current);
        flushSync(() => {
            commit?.();
            setIsEditing(false);
        });
        restoreScrollAnchor(anchor, rootRef.current);
    };

    /**
     * Writes one change to the server. The text on screen already shows the
     * change; a failure leaves it there, marked as not saved, so the reviewer
     * sees what the server does not have and can run the same save again.
     */
    const saveChange = async (change: UtteranceChange) => {
        lastChangeRef.current = change;
        setSaveStatus('saving');
        const { id, speakerSegmentId } = localUtterance;
        unsavedEdits.mark(id);
        const seq = ++saveSeqRef.current;
        const superseded = () => seq !== saveSeqRef.current;
        try {
            // Update text first
            const updatedUtterance = await editUtterance(id, change.text);
            if (superseded()) return;

            // Then update timestamps if the server does not hold them yet
            const { start, end } = savedTimesRef.current;
            if (change.startTimestamp !== start || change.endTimestamp !== end) {
                const { utterance: finalUtterance } = await updateUtteranceTimestamps(
                    id,
                    change.startTimestamp,
                    change.endTimestamp
                );
                if (superseded()) return;
                savedTimesRef.current = { start: finalUtterance.startTimestamp, end: finalUtterance.endTimestamp };
                setLocalUtterance(finalUtterance);

                // Update everything in context in one call
                // This will automatically recalculate and update segment timestamps
                updateUtterance(speakerSegmentId, id, {
                    text: change.text,
                    startTimestamp: change.startTimestamp,
                    endTimestamp: change.endTimestamp,
                    lastModifiedBy: finalUtterance.lastModifiedBy,
                    updatedAt: finalUtterance.updatedAt
                });

                // Call onUpdate if provided (for future extensibility)
                onUpdate?.(finalUtterance);
            } else {
                setLocalUtterance(updatedUtterance);

                // Update just the text in context
                updateUtterance(speakerSegmentId, id, {
                    text: change.text,
                    lastModifiedBy: updatedUtterance.lastModifiedBy,
                    updatedAt: updatedUtterance.updatedAt
                });

                // Call onUpdate if provided (for future extensibility)
                onUpdate?.(updatedUtterance);
            }
            unsavedEdits.clear(id);
            setSaveStatus('saved');
        } catch (error) {
            if (superseded()) return;
            console.error('Failed to edit utterance:', error);
            setSaveStatus('failed');
            toast({
                title: t('common.error'),
                description: t('toasts.editError'),
                variant: 'destructive'
            });
        }
    };

    const retrySave = () => {
        if (lastChangeRef.current) void saveChange(lastChangeRef.current);
    };

    const textChanged = editedText !== localUtterance.text;
    const timestampsChanged = editedStartTime !== localUtterance.startTimestamp || editedEndTime !== localUtterance.endTimestamp;

    const handleEdit = async (e?: React.SyntheticEvent) => {
        e?.preventDefault();

        // Nothing changed - just close the editor
        if (!textChanged && !timestampsChanged) {
            closeEditor();
            return;
        }

        // Optimistic update - immediate
        closeEditor(() => setLocalUtterance({
            ...localUtterance,
            text: editedText,
            startTimestamp: editedStartTime,
            endTimestamp: editedEndTime
        }));

        await saveChange({ text: editedText, startTimestamp: editedStartTime, endTimestamp: editedEndTime });
    };
    handleEditRef.current = handleEdit;

    // Escape and the Cancel button. Changed text goes only after the browser's
    // own confirm: the editor's own dialog would need state and a re-render,
    // and a declined confirm keeps the text under the cursor.
    const handleCancel = () => {
        if (textChanged || timestampsChanged) {
            confirmingRef.current = true;
            const discard = window.confirm(t('editing.discardConfirm'));
            confirmingRef.current = false;
            if (!discard) {
                rootRef.current?.querySelector('textarea')?.focus();
                return;
            }
        }
        closeEditor(() => {
            setEditedText(localUtterance.text);
            setEditedStartTime(localUtterance.startTimestamp);
            setEditedEndTime(localUtterance.endTimestamp);
        });
    };

    /**
     * Focus left the editor for somewhere outside it. The commit waits for the
     * click that took the focus: the editor is a block that collapses into
     * running text, so a commit on mousedown would move the text under the
     * pointer before the click lands on it (a click on a later utterance would
     * then open the wrong one, or none). Focus that leaves with no click, by
     * Tab or a focus() call, commits after a short wait, unless it went to a
     * text field (`waitForClick`): Cmd/Ctrl+F moves the focus into the Find
     * box, and the reviewer expects the editor to stay open beside it. A
     * click back into the editor box cancels the commit.
     */
    const commitOnLeave = ({ waitForClick }: { waitForClick: boolean }) => {
        if (cancelLeaveRef.current) return;
        const run = (e?: Event) => {
            cancel();
            if (e?.target instanceof Node && rootRef.current?.contains(e.target)) return;
            if (editorOpenRef.current) void handleEditRef.current();
        };
        const timer = waitForClick ? null : setTimeout(run, LEAVE_COMMIT_MS);
        const cancel = () => {
            if (timer !== null) clearTimeout(timer);
            document.removeEventListener('click', run, true);
            cancelLeaveRef.current = null;
        };
        document.addEventListener('click', run, true);
        cancelLeaveRef.current = cancel;
    };

    // On the editor box, so that a Tab out of its last button leaves too:
    // focusout bubbles, the textarea alone would miss it.
    const handleEditorBlur = (e: React.FocusEvent<HTMLElement>) => {
        if (!editorOpenRef.current || confirmingRef.current) return;
        if (pointerInsideRef.current) return;
        if (e.relatedTarget instanceof Node && rootRef.current?.contains(e.relatedTarget)) return;
        // The window lost focus; the element is still the active one.
        if (document.activeElement === e.target) return;
        const toTextField = e.relatedTarget instanceof HTMLElement
            && e.relatedTarget.matches('input, textarea, [contenteditable="true"]');
        commitOnLeave({ waitForClick: toTextField });
    };

    const setStartTimeToCurrentVideo = () => {
        setEditedStartTime(currentTimeRef.current);
    };

    const setEndTimeToCurrentVideo = () => {
        setEditedEndTime(currentTimeRef.current);
    };

    const handleDeleteUtterance = async (e: React.MouseEvent) => {
        e.stopPropagation();
        try {
            await deleteUtterance(localUtterance.id);
            if (isSelected) deselectUtterance(localUtterance.id);
            toast({ description: t('toasts.utteranceDeletedSuccessfully', { defaultValue: 'Utterance deleted successfully' }) });
        } catch {
            toast({ title: t('common.error'), description: t('toasts.deleteError', { defaultValue: 'Failed to delete utterance' }), variant: 'destructive' });
        }
    };

    if (localUtterance.drift > options.maxUtteranceDrift) {
        return <span id={localUtterance.id} className="hover:bg-accent utterance transcript-text" />;
    }

    if (isEditing) {
        // The id stays on the editor box, so a seek can still find and reveal
        // the utterance while it is open for editing.
        return (
            <div
                ref={setRootRef}
                id={localUtterance.id}
                className="relative w-full py-1 border border-blue-300 rounded-md p-2 bg-blue-50/30"
                onPointerDownCapture={() => { pointerInsideRef.current = true; }}
                onBlur={handleEditorBlur}
                onFocus={() => cancelLeaveRef.current?.()}
            >
                {/* Text Editor */}
                <form onSubmit={handleEdit} className="relative">
                    <textarea
                        spellCheck={true}
                        lang="el"
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                handleEdit(e);
                            } else if (e.key === 'Escape') {
                                handleCancel();
                            } else if (e.code === 'BracketLeft' && e.shiftKey) {
                                e.preventDefault();
                                setStartTimeToCurrentVideo();
                            } else if (e.code === 'BracketRight' && e.shiftKey) {
                                e.preventDefault();
                                setEndTimeToCurrentVideo();
                            } else if (e.key === 'ArrowLeft' && e.shiftKey) {
                                e.preventDefault();
                                const newTime = Math.max(0, currentTimeRef.current - options.skipInterval);
                                seekTo(newTime);
                            } else if (e.key === 'ArrowRight' && e.shiftKey) {
                                e.preventDefault();
                                seekTo(currentTimeRef.current + options.skipInterval);
                            } else if (e.key === ' ' && e.shiftKey) {
                                e.preventDefault();
                                togglePlayPause();
                            }
                        }}
                        className="w-full resize-none border border-gray-300 rounded-[4px] px-2 py-1 pr-16 text-sm min-h-[2.5em] transcript-text"
                        // Deliberately inline: the changing identity makes React
                        // re-attach this on every render, which re-focuses the
                        // textarea. Every editor shortcut below hangs off its
                        // onKeyDown, so anything that moves focus onto a control
                        // in here — the timestamp buttons, the skip-interval
                        // dropdown — would otherwise leave Enter and Escape dead
                        // until the user clicked back into the text. It does not
                        // take focus from a text field outside the editor, such
                        // as the Find & Replace inputs, whose matches re-render
                        // this utterance.
                        ref={(el) => {
                            if (el) {
                                const active = document.activeElement;
                                const typingElsewhere = active instanceof HTMLElement
                                    && active !== el
                                    && !rootRef.current?.contains(active)
                                    && active.matches('input, textarea, [contenteditable="true"]');
                                if (!typingElsewhere) el.focus();
                                if (clickOffsetRef.current !== null) {
                                    el.selectionStart = el.selectionEnd = clickOffsetRef.current;
                                    clickOffsetRef.current = null;
                                }
                            }
                        }}
                        rows={Math.max(1, editedText.split('\n').length)}
                        style={{
                            height: 'auto',
                            overflow: 'hidden'
                        }}
                        onInput={(e) => {
                            const target = e.target as HTMLTextAreaElement;
                            target.style.height = 'auto';
                            target.style.height = target.scrollHeight + 'px';
                        }}
                    />
                    <div className="absolute top-1 right-1 flex gap-1">
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 w-6 p-0 hover:bg-green-100"
                                    onClick={handleEdit}
                                >
                                    <Check className="h-3.5 w-3.5 text-green-600" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>{t('editing.saveShortcut')}</p>
                            </TooltipContent>
                        </Tooltip>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 w-6 p-0 hover:bg-red-100"
                                    onClick={handleCancel}
                                >
                                    <X className="h-3.5 w-3.5 text-red-600" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>{t('editing.cancelShortcut')}</p>
                            </TooltipContent>
                        </Tooltip>
                    </div>
                </form>
                
                {/* Timestamp Controls - Bottom, subtle */}
                <div className="flex items-center justify-end gap-2 mt-1 pt-1 border-t border-gray-200">
                    <span className="text-[10px] text-gray-400 mr-1">⏱️</span>
                    <div className="flex items-center gap-0.5">
                        <span className="px-1.5 py-0.5 text-[10px] font-mono bg-gray-50 rounded-[4px] text-gray-500">
                            {formatTimestamp(editedStartTime, true)}
                        </span>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-4 w-4 p-0 hover:bg-blue-50"
                                    onClick={setStartTimeToCurrentVideo}
                                >
                                    <Clock className="h-2.5 w-2.5 text-gray-400 hover:text-blue-500" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p className="text-xs">Set start to current time (Shift+[)</p>
                            </TooltipContent>
                        </Tooltip>
                    </div>
                    <span className="text-[10px] text-gray-300">→</span>
                    <div className="flex items-center gap-0.5">
                        <span className="px-1.5 py-0.5 text-[10px] font-mono bg-gray-50 rounded-[4px] text-gray-500">
                            {formatTimestamp(editedEndTime, true)}
                        </span>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-4 w-4 p-0 hover:bg-blue-50"
                                    onClick={setEndTimeToCurrentVideo}
                                >
                                    <Clock className="h-2.5 w-2.5 text-gray-400 hover:text-blue-500" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p className="text-xs">Set end to current time (Shift+])</p>
                            </TooltipContent>
                        </Tooltip>
                    </div>
                </div>
            </div>
        );
    }

    // Show placeholder for empty utterances in editing mode
    const isEmptyUtterance = !localUtterance.text.trim();
    // Display-only transliteration to the active Serbian script (no-op
    // elsewhere). The edit textarea keeps binding the stored text, so edits
    // always write back the canonical script.
    const displayText = options.editable && isEmptyUtterance
        ? '[Empty utterance - click to edit]'
        : localize(localUtterance.text) + ' ';

    const emptyUtteranceClass = options.editable && isEmptyUtterance
        ? 'text-muted-foreground italic'
        : '';

    // Split the utterance text into alternating plain and highlighted spans
    // when find-and-replace has matches inside this utterance. We keep the
    // trailing space (added in `displayText`) outside the marks so the cursor
    // hit-testing math in `getCaretOffsetFromClick` still resolves against
    // contiguous text.
    const renderedDisplay = (() => {
        if (findMatches.length === 0 || (options.editable && isEmptyUtterance)) {
            return displayText;
        }
        // Transliterate the whole text: the script of a letter can depend on
        // its neighbours (Љ before an upper-case letter, the digraph nj). The
        // match offsets index the stored text; displayMatchRange maps them.
        const storedText = localUtterance.text;
        const baseText = localize(storedText);
        const parts: React.ReactNode[] = [];
        let cursor = 0;
        for (const m of findMatches) {
            // Two matches inside one digraph map to the same letter; never
            // repeat text that an earlier mark already shows.
            const [mappedStart, mappedEnd] = displayMatchRange(storedText, m.start, m.end, localize);
            const start = Math.max(mappedStart, cursor);
            const end = Math.max(mappedEnd, start);
            if (start > cursor) parts.push(baseText.slice(cursor, start));
            const isActive = m.globalIndex === activeMatchIndex;
            parts.push(
                <mark
                    key={`${m.start}-${m.end}`}
                    className={cn(
                        'rounded-xs',
                        isActive ? 'bg-orange-400 text-black' : 'bg-yellow-200 text-black',
                    )}
                >
                    {baseText.slice(start, end)}
                </mark>,
            );
            cursor = end;
        }
        if (cursor < baseText.length) parts.push(baseText.slice(cursor));
        // trailing space (matches `displayText` semantics)
        parts.push(' ');
        return parts;
    })();

    // Right-click is handled by the single shared <UtteranceContextMenu> at
    // the Transcript level — it locates the target via these data-attributes
    // and renders one set of items instead of one Radix Menu per utterance.
    const utteranceSpan = (
        <span
            ref={setRootRef}
            className={cn(className, emptyUtteranceClass)}
            id={localUtterance.id}
            data-utterance-id={localUtterance.id}
            data-segment-id={localUtterance.speakerSegmentId}
            data-start-timestamp={localUtterance.startTimestamp}
            onClick={handleClick}
        >
            {excerptHighlighted && !options.editable
                ? <mark className="bg-[hsl(var(--orange)/0.16)] text-inherit">{renderedDisplay}</mark>
                : renderedDisplay}
        </span>
    );

    // The state of the last save, in the running text right after the
    // utterance. The failed state stays until Retry or a later save succeeds.
    // Sits in the running text right after the utterance. The failed state is
    // a small chip, so it reads as a label on the text and not as a sentence.
    const saveIndicator = saveStatus === 'idle' ? null : (
        <span
            className={cn(
                "inline-flex items-center gap-1 align-middle whitespace-nowrap mx-1 text-xs leading-none",
                saveStatus === 'failed' && "rounded-full border border-red-200 bg-red-50 text-red-700 py-0.5 pl-2 pr-0.5",
            )}
            role="status"
            data-save-status={saveStatus}
        >
            {saveStatus === 'saving' && <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
                <span className="sr-only">{t('editing.saving')}</span>
            </>}
            {saveStatus === 'saved' && <>
                <Check className="h-3.5 w-3.5 text-green-600" aria-hidden="true" />
                <span className="sr-only">{t('editing.saved')}</span>
            </>}
            {saveStatus === 'failed' && <>
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="font-medium">{t('editing.notSaved')}</span>
                <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-white px-2 py-0.5 font-medium text-red-700 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    onClick={retrySave}
                >
                    <RotateCw className="h-3 w-3" aria-hidden="true" />
                    {t('editing.retry')}
                </button>
            </>}
        </span>
    );

    // Inline delete button for empty utterances in editing mode.
    if (options.editable && isEmptyUtterance && !isEditing) {
        return (
            <span className="inline-flex items-center gap-1 group">
                {utteranceSpan}
                {saveIndicator}
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-5 w-5 p-0 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-100"
                            onClick={handleDeleteUtterance}
                        >
                            <Trash2 className="h-3 w-3 text-red-600" />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                        <p>Delete empty utterance</p>
                    </TooltipContent>
                </Tooltip>
            </span>
        );
    }

    if (saveIndicator) {
        return <>{utteranceSpan}{saveIndicator}</>;
    }

    return utteranceSpan;
});

export default UtteranceC;
