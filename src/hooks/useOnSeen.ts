'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * Calls `onSeen` when the element scrolls into view, once for each mount. It
 * is the impression that the click events of a block below the fold are read
 * against: an event on mount would make every page view a denominator. An
 * environment without IntersectionObserver counts the mount.
 */
export function useOnSeen<T extends HTMLElement>(onSeen: () => void): RefObject<T | null> {
    const ref = useRef<T>(null);
    const callback = useRef(onSeen);
    callback.current = onSeen;
    const seen = useRef(false);

    useEffect(() => {
        const el = ref.current;
        if (!el || seen.current) return;
        const report = () => {
            if (seen.current) return;
            seen.current = true;
            callback.current();
        };
        if (typeof IntersectionObserver === 'undefined') {
            report();
            return;
        }
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            report();
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    return ref;
}
