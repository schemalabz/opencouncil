"use client";

import { useEffect, useMemo, useState } from 'react';
import { CLASSIFICATIONS, markSelector, type Classification } from '@/lib/minutes/classification';

/** The speeches of a class in the pages, in the order of the document. A speech is the paragraph that holds a mark. */
const speechesOf = (pages: HTMLElement, key: Classification): HTMLElement[] =>
    Array.from(pages.querySelectorAll<HTMLElement>(markSelector(key)), mark => mark.closest('p') ?? mark);

// A bar of the colour of the class in the margin, left of each marked speech.
// A shadow moves no text, so the pages keep their lines while the legend shows.
const PAINT = CLASSIFICATIONS
    .map(({ key, color }) => `p:has(${markSelector(key)}) { box-shadow: -8px 0 0 #fff, -12px 0 0 ${color}; }`)
    .join('\n');

/**
 * The classification of the transcript over the pages of the minutes, for a
 * superadmin. The server put a bookmark on each speech (`markClassification`).
 * This paints each marked speech with the colour of its class, counts the
 * speeches of each class, and goes from one to the next.
 * The counts are of the speeches that the document prints: a template with no
 * preamble block counts no speech of the preamble.
 */
export function ClassificationLegend({ pages }: { pages: HTMLElement }) {
    const speeches = useMemo(() => new Map(CLASSIFICATIONS.map(({ key }) => [key, speechesOf(pages, key)] as const)), [pages]);
    const [cursor, setCursor] = useState<{ key: Classification; index: number } | null>(null);

    useEffect(() => {
        const style = document.createElement('style');
        style.textContent = PAINT;
        pages.append(style);
        return () => style.remove();
    }, [pages]);

    const go = (key: Classification, step: 1 | -1) => {
        const ofClass = speeches.get(key) ?? [];
        if (ofClass.length === 0) return;
        const from = cursor?.key === key ? cursor.index : step === 1 ? -1 : 0;
        const index = (from + step + ofClass.length) % ofClass.length;
        setCursor({ key, index });
        ofClass[index].scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    return (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {CLASSIFICATIONS.map(({ key, label, color }) => {
                const count = speeches.get(key)?.length ?? 0;
                const active = cursor?.key === key;
                return (
                    <li key={key} className="flex items-center gap-1">
                        <span className="h-3 w-3 rounded-[4px] border border-gray-400" style={{ backgroundColor: color }} aria-hidden="true" />
                        <span className={active ? 'font-bold' : undefined}>{label}</span>
                        <span className="text-muted-foreground">({active ? `${cursor.index + 1}/` : ''}{count})</span>
                        {count > 0 && (
                            <>
                                <button type="button" onClick={() => go(key, -1)} className="px-0.5 text-muted-foreground hover:text-foreground" aria-label={`Previous ${label}`}>&#9650;</button>
                                <button type="button" onClick={() => go(key, 1)} className="px-0.5 text-muted-foreground hover:text-foreground" aria-label={`Next ${label}`}>&#9660;</button>
                            </>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
