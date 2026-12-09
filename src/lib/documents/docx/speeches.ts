import { AlignmentType, Paragraph, TextRun } from 'docx';
import type { MinutesTranscriptEntry } from '@/lib/minutes/types';
import { formatTimestamp } from '@/lib/utils';
import { FONT_SIZE } from './style';

/** The speeches of the minutes, one paragraph for each: the speaker's line, then the words. */
export function speechParagraphs(entries: MinutesTranscriptEntry[]): Paragraph[] {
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

        paragraphs.push(new Paragraph({ children, spacing: { before: 160, after: 160 } }));
    }

    return paragraphs;
}
