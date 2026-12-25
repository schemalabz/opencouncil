import { HeadingLevel, Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType } from 'docx';
import { formatRollCallMemberNote, rollCallPool } from '@/lib/minutes/builders';
import type { MinutesRollCallMember } from '@/lib/minutes/types';
import { block, type Choices } from '../block';
import { AFTER_BLOCK, blockEnd } from '../choices';
import { FONT_SIZE } from '../docx/style';

/** The columns in twips: a number, the present member, a number, the absent member. The sum is the text width of an A4 page. */
const COLUMN_WIDTHS = [700, 3800, 700, 3800];

const cell = (children: TextRun[]) => new TableCell({ children: [new Paragraph({ spacing: { before: 40, after: 40 }, children })] });
const text = (value: string) => cell([new TextRun({ text: value, size: FONT_SIZE.BODY })]);
const heading = (value: string) => cell([new TextRun({ text: value, bold: true, size: FONT_SIZE.BODY })]);

/** The number and the name of the member of a row. A column that has no member on the row has two empty cells. */
function memberCells(entry: MinutesRollCallMember | undefined, number: number): TableCell[] {
    if (!entry) return [cell([]), cell([])];
    const note = formatRollCallMemberNote(entry);
    return [
        text(String(number)),
        cell([
            new TextRun({ text: entry.member.name, size: FONT_SIZE.BODY }),
            ...(note ? [new TextRun({ text: ` (${note})`, size: FONT_SIZE.BODY, color: '666666' })] : []),
        ]),
    ];
}

const SETTINGS = { after: AFTER_BLOCK } as const satisfies Choices;

/**
 * The members who were present and the members who were absent at the start of
 * the meeting, as one table with a number for each member (#1133). Each
 * member of the roll call is in one of the two columns, the president too:
 * the count of the two columns is the count of the members. The table has no
 * party and no office, and it follows the order of the composition.
 *
 * The block is for a body of any type. `rollCall` prints the composition and
 * the lines of the mayor and of the president.
 */
export const presentAbsentTable = block({
    type: 'presentAbsentTable',
    label: { el: 'Πίνακας παρόντων και απόντων με αρίθμηση', en: 'Numbered table of present and absent members' },
    description: {
        el: 'Ένας πίνακας με τίτλο «ΠΑΡΟΝΤΕΣ – ΑΠΟΝΤΕΣ»: τα μέλη που ήταν παρόντα και τα μέλη που ήταν απόντα στην έναρξη της συνεδρίασης, ένα σε κάθε γραμμή, με αύξοντα αριθμό.',
        en: 'One table under the title «ΠΑΡΟΝΤΕΣ – ΑΠΟΝΤΕΣ»: the members who were present and the members who were absent at the start of the meeting, one on each row, with a number.',
    },
    settings: SETTINGS,
    async render(context, { after }) {
        const { councilComposition: composition, absentMembers } = await context.minutes();
        if (!composition || !absentMembers) return [];

        const absentIds = new Set(absentMembers.map(m => m.personId));
        const pool = rollCallPool(composition);
        if (pool.length === 0) return [];
        const present = pool.filter(entry => !absentIds.has(entry.member.personId));
        const absent = pool.filter(entry => absentIds.has(entry.member.personId));

        return [
            new Paragraph({
                heading: HeadingLevel.HEADING_2,
                spacing: { before: 360, after: 200 },
                children: [new TextRun({ text: 'ΠΑΡΟΝΤΕΣ – ΑΠΟΝΤΕΣ', size: FONT_SIZE.HEADING, bold: true })],
            }),
            new Table({
                layout: TableLayoutType.FIXED,
                width: { size: COLUMN_WIDTHS.reduce((sum, width) => sum + width, 0), type: WidthType.DXA },
                columnWidths: COLUMN_WIDTHS,
                margins: { left: 100, right: 100 },
                rows: [
                    new TableRow({
                        tableHeader: true,
                        children: [heading('Α/Α'), heading(`ΠΑΡΟΝΤΕΣ (${present.length})`), heading('Α/Α'), heading(`ΑΠΟΝΤΕΣ (${absent.length})`)],
                    }),
                    ...Array.from({ length: Math.max(present.length, absent.length) }, (_, row) => new TableRow({
                        cantSplit: true,
                        children: [...memberCells(present[row], row + 1), ...memberCells(absent[row], row + 1)],
                    })),
                ],
            }),
            ...blockEnd(after),
        ];
    },
});
