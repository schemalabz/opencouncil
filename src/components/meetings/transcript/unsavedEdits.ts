import { useEffect, useSyncExternalStore } from 'react';

/**
 * The utterances whose last save still runs or has failed. One transcript is
 * open at a time, so one module-level set serves the page. A context value
 * would re-render every utterance of the transcript (~9K) each time one of
 * them starts a save.
 */
const unsaved = new Set<string>();
const listeners = new Set<() => void>();

function notify() {
    listeners.forEach(listener => listener());
}

export const unsavedEdits = {
    mark(utteranceId: string): void {
        if (unsaved.has(utteranceId)) return;
        unsaved.add(utteranceId);
        notify();
    },
    clear(utteranceId: string): void {
        if (unsaved.delete(utteranceId)) notify();
    },
    count(): number {
        return unsaved.size;
    },
    subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
};

const serverCount = () => 0;

export function useUnsavedEditsCount(): number {
    return useSyncExternalStore(unsavedEdits.subscribe, unsavedEdits.count, serverCount);
}

/**
 * Asks the browser for its "leave site?" alert while an edit is unsaved. A
 * hard exit (reload, tab close, external link) is the only exit a page can
 * stop; the listener is on only while needed, so a plain page keeps bfcache.
 */
export function useUnsavedEditsGuard(): void {
    const hasUnsaved = useUnsavedEditsCount() > 0;
    useEffect(() => {
        if (!hasUnsaved) return;
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = ''; // required to trigger the native alert in most browsers
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [hasUnsaved]);
}
