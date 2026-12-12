import { block } from '../block';
import { speechParagraphs } from '../docx/speeches';

/** The speeches after the last subject: the close of the meeting. */
export const epilogue = block({
    type: 'epilogue',
    label: { el: 'Ομιλίες μετά το τελευταίο θέμα', en: 'Speeches after the last subject' },
    settings: {},
    async render(context) {
        return speechParagraphs((await context.minutes()).epilogueEntries);
    },
});
