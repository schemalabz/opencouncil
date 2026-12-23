import { AlignmentType, Paragraph, TextRun } from 'docx';
import { block } from '../block';
import { FONT_SIZE, greekCapitals } from '../docx/style';

/**
 * The full composition of a committee on the date of the meeting (#1152), as
 * the decisions of a Δημοτική Επιτροπή print it: the heading, then one line for
 * the president, one for the regular members and one for the substitute
 * members. A line with no name does not print. The attendance is the block
 * `rollCall`.
 */
export const committeeComposition = block({
    type: 'committeeComposition',
    label: { el: 'Πλήρης σύνθεση επιτροπής', en: 'Full composition of a committee' },
    description: {
        el: 'Ο πρόεδρος, τα τακτικά και τα αναπληρωματικά μέλη της επιτροπής την ημέρα της συνεδρίασης, όποιος και αν ήταν παρών.',
        en: 'The president, the regular members and the substitute members of the committee on the date of the meeting, whoever attended.',
    },
    settings: {},
    async render(context) {
        const composition = (await context.minutes()).committeeComposition;
        if (!composition) return [];
        const { president, regularMembers, substituteMembers } = composition;

        const line = (label: string, text: string) => new Paragraph({
            spacing: { before: 80, after: 80 },
            children: [
                new TextRun({ text: `${label}: `, bold: true, size: FONT_SIZE.BODY }),
                new TextRun({ text: greekCapitals(text), size: FONT_SIZE.BODY }),
            ],
        });
        const names = (seats: { name: string }[]) => `${seats.map(seat => seat.name).join(', ')}.`;

        const lines = [
            ...(president ? [line('ΠΡΟΕΔΡΟΣ', president.office ? `${president.name} (${president.office})` : president.name)] : []),
            ...(regularMembers.length > 0 ? [line('ΤΑΚΤΙΚΑ', names(regularMembers))] : []),
            ...(substituteMembers.length > 0 ? [line('ΑΝΑΠΛΗΡΩΜΑΤΙΚΑ', names(substituteMembers))] : []),
        ];
        if (lines.length === 0) return [];

        return [
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 240, after: 160 },
                children: [new TextRun({ text: 'ΜΕΛΗ ΔΗΜΟΤΙΚΗΣ ΕΠΙΤΡΟΠΗΣ', bold: true, size: FONT_SIZE.BODY })],
            }),
            ...lines,
        ];
    },
});
