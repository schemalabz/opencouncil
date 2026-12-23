import { AlignmentType, Paragraph, Table, TableBorders, TableCell, TableLayoutType, TableRow, TextRun, WidthType } from 'docx';
import type { MinutesSigner } from '@/lib/minutes/types';
import { block } from '../block';
import { FONT_SIZE } from '../docx/style';

/** The text width of an A4 page of the minutes, in twips. */
const BLOCK_WIDTH = 9000;
/** The empty lines between the title and the name: the space for the signature. */
const SIGNATURE_LINES = 3;

/** One signer: the title, the space for the signature, and the name. */
function signerCell({ title, name }: MinutesSigner): TableCell {
    const line = (text: string, bold = false) => new Paragraph({
        alignment: AlignmentType.CENTER,
        keepNext: true,
        children: [new TextRun({ text, bold, size: FONT_SIZE.BODY })],
    });
    return new TableCell({
        children: [
            line(title, true),
            ...Array.from({ length: SIGNATURE_LINES }, () => line('')),
            line(name),
        ],
    });
}

/**
 * The signatures at the end of the minutes (#1050): the person who presided
 * on the left and the secretary on the right, each with a title, space for the
 * signature and a name. A signer that the minutes cannot name has no column,
 * so a body with no secretary prints the president only.
 */
export const signatures = block({
    type: 'signatures',
    label: { el: 'Υπογραφές', en: 'Signatures' },
    description: {
        el: 'Ο Πρόεδρος ή όποιος προήδρευσε, και ο Γραμματέας: τίτλος, χώρος για την υπογραφή και όνομα.',
        en: 'The president or the person who presided, and the secretary: a title, space for the signature and a name.',
    },
    settings: {},
    missingValues: minutes => minutes.signers?.missing ?? [],
    async render(context) {
        const { signers } = await context.minutes();
        const cells = [signers?.presiding, signers?.secretary]
            .filter((signer): signer is MinutesSigner => !!signer)
            .map(signerCell);
        if (cells.length === 0) return [];

        return [
            // The space above the block. A table has no spacing of its own.
            new Paragraph({ spacing: { before: 600 }, keepNext: true }),
            new Table({
                layout: TableLayoutType.FIXED,
                width: { size: BLOCK_WIDTH, type: WidthType.DXA },
                columnWidths: cells.map(() => BLOCK_WIDTH / cells.length),
                borders: TableBorders.NONE,
                // A signature does not stand on one page with its name on the next.
                rows: [new TableRow({ cantSplit: true, children: cells })],
            }),
        ];
    },
});
