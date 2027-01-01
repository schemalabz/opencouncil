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
    description: {
        el: 'Μία πρόταση με σταθερή διατύπωση: η διαπίστωση της απαρτίας και ποιος κήρυξε την έναρξη της συνεδρίασης.',
        en: 'One sentence with fixed words: the quorum check and who started the meeting.',
    },
    settings: {},
    missingValues: minutes => minutes.fixedSentences?.quorumStart.missing ?? [],
    async render(context) {
        return sentenceParagraphs((await context.minutes()).fixedSentences?.quorumStart);
    },
});
