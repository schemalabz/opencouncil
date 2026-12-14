import type { ReactNode } from "react";

/**
 * The keyboard key of a control, as a small faded keycap inside it. It takes
 * the colour of its button, so it reads on both the primary and the outline
 * buttons. Screen readers get the key from `aria-keyshortcuts` instead.
 */
export default function KeyHint({ children }: { children: ReactNode }) {
    return (
        <kbd
            aria-hidden
            className="ml-2.5 inline-flex items-center rounded-[4px] border border-current px-1.5 py-0.5 font-sans text-[0.6em] font-medium leading-none opacity-50"
        >
            {children}
        </kbd>
    );
}
