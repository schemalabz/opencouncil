/**
 * The id of a city while a person types it. A dash at the end stays, because
 * the next letter comes after it.
 */
export function cityIdWhileTyping(text: string): string {
    return text
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-/, '')
}

/** The id that a text gives: the letters a-z, with one dash between two words. */
export function cityIdFromText(text: string): string {
    return cityIdWhileTyping(text.trim()).replace(/-$/, '')
}
