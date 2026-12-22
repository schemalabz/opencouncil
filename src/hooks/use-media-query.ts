'use client';

import { useCallback, useSyncExternalStore } from 'react';

interface SharedQuery {
    media: MediaQueryList;
    subscribers: Set<() => void>;
    notify: () => void;
}

/**
 * One native listener per query, shared by every component that asks it. The
 * transcript asks once per speaker segment, and React renders synchronously
 * after each native `change` listener: with a listener per segment, a window
 * that crossed the breakpoint ran hundreds of nested renders and hit React's
 * update limit (error #185).
 */
const sharedQueries = new Map<string, SharedQuery>();

function subscribeTo(query: string, onChange: () => void): () => void {
    let shared = sharedQueries.get(query);
    if (!shared) {
        const subscribers = new Set<() => void>();
        shared = {
            media: window.matchMedia(query),
            subscribers,
            notify: () => subscribers.forEach((subscriber) => subscriber()),
        };
        shared.media.addEventListener('change', shared.notify);
        sharedQueries.set(query, shared);
    }
    const { media, subscribers, notify } = shared;
    subscribers.add(onChange);

    return () => {
        subscribers.delete(onChange);
        if (subscribers.size > 0) return;
        media.removeEventListener('change', notify);
        sharedQueries.delete(query);
    };
}

/** Whether the media query matches; false on the server and during hydration. */
export function useMediaQuery(query: string): boolean {
    const subscribe = useCallback((onChange: () => void) => subscribeTo(query, onChange), [query]);
    return useSyncExternalStore(
        subscribe,
        () => (sharedQueries.get(query)?.media ?? window.matchMedia(query)).matches,
        () => false,
    );
}
