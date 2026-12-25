import { block } from '../block';
import { sentenceParagraphs } from '../docx/sentence';

/**
 * The invitation paragraph: who called the meeting, and the kind, the body,
 * the date, the format and the place of the meeting. The words are fixed
 * (`invitationSentence`), so each template with this block prints the same ones.
 */
export const invitationParagraph = block({
    type: 'invitationParagraph',
    label: { el: 'Παράγραφος πρόσκλησης', en: 'Invitation paragraph' },
    description: {
        el: 'Μία πρόταση με σταθερή διατύπωση: ποιος συγκάλεσε τη συνεδρίαση, ποιο όργανο συνεδρίασε, πότε, με ποιον τρόπο και πού.',
        en: 'One sentence with fixed words: who called the meeting, which body met, when, how and where.',
    },
    settings: {},
    missingValues: minutes => minutes.fixedSentences?.invitation.missing ?? [],
    async render(context) {
        return sentenceParagraphs((await context.minutes()).fixedSentences?.invitation);
    },
});
