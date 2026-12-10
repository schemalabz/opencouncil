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

/** Capital letters as Greek prints them: no accent (τόνος), and the diaeresis stays («ΠΟΥΡΣΑΪΤΙΔΗΣ»). */
export function greekCapitals(text: string): string {
    return text.toLocaleUpperCase('el').normalize('NFD').replace(/[\u0300-\u0307\u0309-\u036f]/g, '').normalize('NFC');
}

/** Strip Greek diacritics — uppercase Greek convention omits accents (τόνοι). */
export function stripDiacritics(text: string): string {
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
