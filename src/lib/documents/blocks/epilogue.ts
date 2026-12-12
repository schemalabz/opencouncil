import { block } from '../block';
import { SPEECH_FORM } from '../choices';
import { speechParagraphs } from '../docx/speeches';

/** The speeches after the last subject: the close of the meeting. */
export const epilogue = block({
    type: 'epilogue',
    label: { el: 'Ομιλίες μετά το τελευταίο θέμα', en: 'Speeches after the last subject' },
    description: {
        el: 'Όσα ειπώθηκαν μετά το τελευταίο θέμα, ως τη λήξη της συνεδρίασης.',
        en: 'The speeches after the last subject, to the close of the meeting.',
    },
    settings: { speeches: SPEECH_FORM },
    async render(context, { speeches }) {
        return speechParagraphs((await context.minutes()).epilogueEntries, speeches);
    },
});
