import { HeadingLevel, PageReference, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { getWithdrawnLabelGreek } from '@/lib/minutes/builders';
import type { MinutesSubject } from '@/lib/minutes/types';
import { compareAgendaPosition } from '@/lib/utils';
import { block, type DocxElement } from '../block';
import { FONT_SIZE } from '../docx/style';
import { hasSubjectSection, subjectAnchor } from '../docx/subjectAnchor';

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

/**
 * The subjects as two tables with the decision number and the page of each:
 * the subjects of the agenda, then the subjects outside the agenda.
 */
export const subjectList = block({
    type: 'subjectList',
    label: { el: 'Πίνακας θεμάτων', en: 'Table of subjects' },
    description: {
        el: 'Δύο πίνακες με τα θέματα, τον αριθμό της απόφασης και τη σελίδα του καθενός: πρώτα τα θέματα της ημερήσιας διάταξης, μετά τα εκτός ημερήσιας.',
        en: 'Two tables of the subjects with the decision number and the page of each: the subjects of the agenda, then the subjects outside the agenda.',
    },
    settings: {},
    // Each line links to the bookmark that the subjects block puts on its subject.
    needs: ['subjects'],
    async render(context) {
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
            elements.push(subjectTable(agenda, false));
        }

        if (outOfAgenda.length > 0) {
            elements.push(new Paragraph({
                heading: HeadingLevel.HEADING_1,
                spacing: { before: agenda.length > 0 ? 480 : 360, after: 200 },
                children: [new TextRun({ text: 'ΕΚΤΟΣ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ ΘΕΜΑΤΑ', size: FONT_SIZE.HEADING, bold: true })],
            }));
            elements.push(subjectTable(outOfAgenda, true));
        }

        elements.push(new Paragraph({ pageBreakBefore: true }));
        return elements;
    },
});
