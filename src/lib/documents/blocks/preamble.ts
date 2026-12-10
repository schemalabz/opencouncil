import { block } from '../block';
import { SPEECH_FORM } from '../choices';
import { speechParagraphs } from '../docx/speeches';

/** The speeches before the first subject: the opening of the meeting and what belongs to no subject. */
export const preamble = block({
    type: 'preamble',
    label: { el: 'Ομιλίες πριν από το πρώτο θέμα', en: 'Speeches before the first subject' },
    description: {
        el: 'Όσα ειπώθηκαν πριν από το πρώτο θέμα: η έναρξη της συνεδρίασης και ό,τι δεν ανήκει σε κάποιο θέμα.',
        en: 'The speeches before the first subject: the opening of the meeting and what belongs to no subject.',
    },
    settings: { speeches: SPEECH_FORM },
    async render(context, { speeches }) {
        return speechParagraphs((await context.minutes()).preambleEntries, speeches);
    },
});
