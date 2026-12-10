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
    settings: {},
    fixedSentence: 'invitation',
    async render(context) {
        return sentenceParagraphs((await context.minutes()).fixedSentences?.invitation);
    },
});
