import { AlignmentType, Bookmark, Paragraph, TextRun, type IParagraphOptions } from 'docx';
import type { MinutesSpeakerEntry, MinutesTranscriptEntry } from '@/lib/minutes/types';
import { formatTimestamp } from '@/lib/formatters/time';
import type { SpeechForm } from '../choices';
import { FONT_SIZE, greekCapitals } from './style';

type Speech = Pick<IParagraphOptions, 'spacing'> & { children: TextRun[] };

/** One speech in each form of `SPEECH_FORM`. A new form is one option there and one function here. */
const SPEECH: Record<SpeechForm, (entry: MinutesSpeakerEntry) => Speech> = {
    // «Κ. Κασάπης (ΝΔ) Πρόεδρος 03:03:51», then the words on the next line
    detailed(entry) {
        const partyLabel = entry.partyLabel ? `(${entry.partyLabel}) ` : '';
        const nameWithParty = `${entry.speakerName} ${partyLabel}`;
        const children: TextRun[] = [
            new TextRun({ text: nameWithParty, bold: true, size: FONT_SIZE.BODY }),
        ];
        if (entry.role) {
            children.push(new TextRun({ text: `${entry.role} `, size: FONT_SIZE.SMALL, color: '666666' }));
        }
        children.push(new TextRun({ text: formatTimestamp(entry.timestamp), size: FONT_SIZE.SMALL, color: '666666' }));
        children.push(new TextRun({ text: entry.text, size: FONT_SIZE.BODY, break: 1 }));

        return { children, spacing: { before: 160, after: 160 } };
    },
    // «ΠΡΟΕΔΡΟΣ (Κ. ΚΑΣΑΠΗΣ): the words», as the minutes of a committee print a speech: no party and no time
    inline(entry) {
        const name = greekCapitals(entry.speakerName);
        const speaker = entry.role ? `${greekCapitals(entry.role)} (${name})` : name;

        return {
            spacing: { before: 120, after: 120 },
            children: [
                new TextRun({ text: `${speaker}: `, bold: true, size: FONT_SIZE.BODY }),
                new TextRun({ text: entry.text, size: FONT_SIZE.BODY }),
            ],
        };
    },
};

/** The speeches of the minutes, one paragraph for each, in the form that the block holds. */
export function speechParagraphs(entries: MinutesTranscriptEntry[], form: SpeechForm): Paragraph[] {
    const paragraphs: Paragraph[] = [];

    for (const entry of entries) {
        if (entry.type === 'cross-subject') {
            const text = entry.direction === 'start'
                ? `[ Σχετικά με: «${entry.subject.name}» ]`
                : '[ Συνέχεια συζήτησης ]';
            paragraphs.push(new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 120, after: 120 },
                children: [
                    new TextRun({
                        text,
                        italics: true,
                        color: '999999',
                        size: FONT_SIZE.SMALL,
                    }),
                ],
            }));
            continue;
        }

        const { spacing, children } = SPEECH[form](entry);
        paragraphs.push(new Paragraph({
            spacing,
            children: entry.bookmark ? [new Bookmark({ id: entry.bookmark, children: [] }), ...children] : children,
        }));
    }

    return paragraphs;
}
