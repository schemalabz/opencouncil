import { ExternalLink } from 'lucide-react';

/**
 * The mark of a link that opens a new tab: an icon for the eye and the same
 * words for a screen reader. Put it inside the link, after the link text.
 */
export function NewTabMark({ label, className = 'ml-0.5 h-2.5 w-2.5' }: {
    /** The localized words, for example "opens in a new tab". */
    label: string;
    /** Size and spacing of the icon. */
    className?: string;
}) {
    return (
        <>
            <ExternalLink className={`inline shrink-0 align-baseline ${className}`} aria-hidden />
            <span className="sr-only"> ({label})</span>
        </>
    );
}
