/** The text sizes of the minutes, in half-points. */
export const FONT_SIZE = {
    TITLE: 32,      // 16pt
    SUBTITLE: 28,   // 14pt
    BODY: 22,       // 11pt
    HEADING: 26,    // 13pt
    SMALL: 20,      // 10pt
    CAPTION: 18,    // 9pt
};

export const BRANDING_FONT = 'Relative Book Pro';

/** Strip Greek diacritics — uppercase Greek convention omits accents (τόνοι). */
export function stripDiacritics(text: string): string {
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
