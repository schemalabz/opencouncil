import { Paragraph, TextRun } from 'docx';
import type { FixedSentence } from '@/lib/minutes/types';
import { FONT_SIZE } from './style';

/** A fixed sentence of the minutes as one body paragraph. Nothing for minutes that hold no sentence. */
export function sentenceParagraphs(sentence: FixedSentence | undefined): Paragraph[] {
    if (!sentence?.text) return [];
    return [new Paragraph({
        spacing: { before: 200, after: 200 },
        children: [new TextRun({ text: sentence.text, size: FONT_SIZE.BODY })],
    })];
}
