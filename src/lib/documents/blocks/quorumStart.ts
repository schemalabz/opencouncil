import { block } from '../block';
import { sentenceParagraphs } from '../docx/sentence';

/**
 * The quorum and start sentence: the person who presided opens the meeting.
 * The words are fixed (`quorumStartSentence`), so each template with this
 * block prints the same ones.
 */
export const quorumStart = block({
    type: 'quorumStart',
    label: { el: 'Απαρτία και έναρξη', en: 'Quorum and start' },
    settings: {},
    fixedSentence: 'quorumStart',
    async render(context) {
        return sentenceParagraphs((await context.minutes()).fixedSentences?.quorumStart);
    },
});
