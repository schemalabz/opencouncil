// The choices that more than one block has. A block puts one in its
// `settings`, so each block asks the same question with the same words and
// prints each answer in the same way. A choice of one block stays in the file
// of that block.
//
// The first option of a choice is what the documents printed before the
// choice existed: a template that holds no value prints the same document.
import { Paragraph } from 'docx';
import type { Choice, ChoiceValue } from './block';

/** How a block prints the speeches: `speechParagraphs` prints each form. */
export const SPEECH_FORM = {
    label: { el: 'Μορφή ομιλιών', en: 'Form of the speeches' },
    options: [
        {
            value: 'detailed',
            label: { el: 'Όνομα, παράταξη, ιδιότητα και ώρα· τα λόγια από κάτω', en: 'Name, party, role and time, then the words below' },
        },
        {
            value: 'inline',
            label: { el: 'Ιδιότητα και όνομα· τα λόγια στην ίδια γραμμή', en: 'Role and name, then the words on the same line' },
        },
    ],
} as const satisfies Choice;

export type SpeechForm = ChoiceValue<typeof SPEECH_FORM>;

/** Where the block after this one starts. */
export const AFTER_BLOCK = {
    label: { el: 'Μετά την ενότητα', en: 'After the block' },
    options: [
        { value: 'newPage', label: { el: 'Αλλαγή σελίδας', en: 'A new page' } },
        { value: 'samePage', label: { el: 'Συνέχεια στην ίδια σελίδα', en: 'The same page' } },
    ],
} as const satisfies Choice;

/** The end of a block that printed something, for the value of `AFTER_BLOCK`. */
export function blockEnd(after: ChoiceValue<typeof AFTER_BLOCK>): Paragraph[] {
    return after === 'newPage' ? [new Paragraph({ pageBreakBefore: true })] : [];
}
