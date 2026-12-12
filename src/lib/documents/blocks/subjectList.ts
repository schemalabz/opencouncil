import { HeadingLevel, PageReference, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { getWithdrawnLabelGreek } from '@/lib/minutes/builders';
import type { MinutesSubject } from '@/lib/minutes/types';
import { compareAgendaPosition } from '@/lib/utils';
import { block, type Choice, type ChoiceValue, type DocxElement } from '../block';
import { AFTER_BLOCK, blockEnd } from '../choices';
import { FONT_SIZE } from '../docx/style';
import { hasSubjectSection, subjectAnchor, subjectHeading } from '../docx/subjectAnchor';

const FORM = {
    label: { el: 'Μορφή', en: 'Form' },
    options: [
        // Each line of the table links to the bookmark that the subjects block puts on its subject.
        { value: 'table', label: { el: 'Πίνακας με αριθμό απόφασης και σελίδα', en: 'A table with the decision number and the page' }, needs: ['subjects'] },
        { value: 'list', label: { el: 'Απλή λίστα', en: 'A plain list' } },
    ],
} as const satisfies Choice;

function cell(text: string, bold: boolean): TableCell {
    return new TableCell({
        children: [new Paragraph({
            spacing: { before: 40, after: 40 },
            children: [new TextRun({ text, bold, size: FONT_SIZE.SMALL })],
        })],
    });
}

function subjectTable(subjects: MinutesSubject[], useSequentialNumbers: boolean): Table {
    const headerRow = new TableRow({
        tableHeader: true,
        children: [
            cell('Α/Α', true),
            cell('Θέμα', true),
            cell('Αρ. Απόφασης', true),
            cell('Σελ.', true),
        ],
    });

    const dataRows = subjects.map((subject, index) => {
        const seqNum = useSequentialNumbers ? `${index + 1}` : `${subject.agendaItemIndex ?? ''}`;
        const decisionText = subject.withdrawn
            ? getWithdrawnLabelGreek(subject)
            : (subject.decision?.decisionNumber ?? '');

        return new TableRow({
            children: [
                cell(seqNum, false),
                cell(subject.name, false),
                cell(decisionText, false),
                hasSubjectSection(subject)
                    ? new TableCell({
                        children: [new Paragraph({
                            spacing: { before: 40, after: 40 },
                            // `\h` makes the page number a link to the subject. LibreOffice
                            // links every page reference; Word links only one with `\h`.
                            children: [new PageReference(subjectAnchor(subject.subjectId), { hyperlink: true })],
                        })],
                    })
                    : cell('', false),
            ],
        });
    });

    return new Table({
        columnWidths: [800, 5400, 1800, 800],
        rows: [headerRow, ...dataRows],
    });
}

/** One line for each subject: its heading, and the word for a subject that the body did not discuss. */
function subjectLines(subjects: MinutesSubject[], useSequentialNumbers: boolean): Paragraph[] {
    return subjects.map((subject, index) => new Paragraph({
        spacing: { before: 60, after: 60 },
        children: [
            new TextRun({ text: useSequentialNumbers ? `${index + 1}. ${subject.name}` : subjectHeading(subject), size: FONT_SIZE.BODY }),
            ...(subject.withdrawn
                ? [new TextRun({ text: ` (${getWithdrawnLabelGreek(subject)})`, size: FONT_SIZE.BODY, color: '666666' })]
                : []),
        ],
    }));
}

/** One group of subjects in each form of `FORM`. `useSequentialNumbers`: the subjects have no number of their own. */
const GROUP: Record<ChoiceValue<typeof FORM>, (subjects: MinutesSubject[], useSequentialNumbers: boolean) => DocxElement[]> = {
    table: (subjects, useSequentialNumbers) => [subjectTable(subjects, useSequentialNumbers)],
    list: subjectLines,
};

/**
 * The subjects in two groups: the subjects of the agenda, then the subjects
 * outside the agenda. A group is a table with the decision number and the page
 * of each subject, or a plain list.
 */
export const subjectList = block({
    type: 'subjectList',
    label: { el: 'Κατάλογος θεμάτων', en: 'List of subjects' },
    description: {
        el: 'Τα θέματα σε δύο ομάδες: πρώτα της ημερήσιας διάταξης, μετά τα εκτός ημερήσιας. Κάθε ομάδα είναι πίνακας με τον αριθμό της απόφασης και τη σελίδα κάθε θέματος, ή απλή λίστα.',
        en: 'The subjects in two groups: the subjects of the agenda, then the subjects outside the agenda. A group is a table with the decision number and the page of each subject, or a plain list.',
    },
    settings: { form: FORM, after: AFTER_BLOCK },
    async render(context, { form, after }) {
        const { subjects } = await context.minutes();
        if (subjects.length === 0) return [];

        const elements: DocxElement[] = [];
        const agenda = subjects
            .filter(s => s.nonAgendaReason !== 'outOfAgenda')
            .sort(compareAgendaPosition);
        const outOfAgenda = subjects.filter(s => s.nonAgendaReason === 'outOfAgenda');

        if (agenda.length > 0) {
            elements.push(new Paragraph({
                heading: HeadingLevel.HEADING_1,
                spacing: { before: 360, after: 200 },
                children: [new TextRun({ text: 'ΘΕΜΑΤΑ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ', size: FONT_SIZE.HEADING, bold: true })],
            }));
            elements.push(...GROUP[form](agenda, false));
        }

        if (outOfAgenda.length > 0) {
            elements.push(new Paragraph({
                heading: HeadingLevel.HEADING_1,
                spacing: { before: agenda.length > 0 ? 480 : 360, after: 200 },
                children: [new TextRun({ text: 'ΕΚΤΟΣ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ ΘΕΜΑΤΑ', size: FONT_SIZE.HEADING, bold: true })],
            }));
            elements.push(...GROUP[form](outOfAgenda, true));
        }

        elements.push(...blockEnd(after));
        return elements;
    },
});
