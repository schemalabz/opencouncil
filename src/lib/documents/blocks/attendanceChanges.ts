import { Paragraph, TextRun } from 'docx';
import { formatChangePosition } from '@/lib/minutes/builders';
import { block } from '../block';
import { FONT_SIZE } from '../docx/style';

/** The members who came or left during the meeting: «Προσελεύσεις», then «Αποχωρήσεις». */
export const attendanceChanges = block({
    type: 'attendanceChanges',
    label: { el: 'Προσελεύσεις και αποχωρήσεις', en: 'Arrivals and departures' },
    description: {
        el: 'Τα μέλη που προσήλθαν ή αποχώρησαν όσο διαρκούσε η συνεδρίαση.',
        en: 'The members who came or left during the meeting.',
    },
    settings: {},
    async render(context) {
        const { attendanceChanges: changes } = await context.minutes();
        const lists = [
            { heading: 'Προσελεύσεις', changes: changes.filter(c => c.type === 'arrival') },
            { heading: 'Αποχωρήσεις', changes: changes.filter(c => c.type === 'departure') },
        ];

        return lists.filter(list => list.changes.length > 0).flatMap(list => [
            new Paragraph({
                spacing: { before: 200, after: 100 },
                children: [new TextRun({ text: list.heading, bold: true, size: FONT_SIZE.BODY })],
            }),
            ...list.changes.map(change => new Paragraph({
                bullet: { level: 0 },
                spacing: { before: 40, after: 40 },
                children: [
                    new TextRun({ text: change.name, size: FONT_SIZE.BODY }),
                    new TextRun({ text: ` — ${formatChangePosition(change)}`, size: FONT_SIZE.BODY, color: '666666' }),
                ],
            })),
        ]);
    },
});
