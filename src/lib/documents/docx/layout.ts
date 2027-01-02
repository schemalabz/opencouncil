import { AlignmentType, Footer, Header, PageNumber, Paragraph, TextRun, type IPropertiesOptions, type ISectionOptions } from 'docx';
import type { DocumentData } from '../block';
import type { Layout } from '../layouts';
import { FONT_SIZE } from './style';

const HEADER_STYLE = { size: 16 /* 8pt */, color: '888888' };

type Side = typeof AlignmentType.LEFT | typeof AlignmentType.RIGHT;

const headerText = (text: string, alignment: Side) => new Header({
    children: [new Paragraph({ alignment, children: [new TextRun({ text, ...HEADER_STYLE })] })],
});
const pageNumber = (alignment: Side) => new Footer({
    children: [new Paragraph({ alignment, children: [new TextRun({ children: [PageNumber.CURRENT], size: FONT_SIZE.BODY })] })],
});

/** What a layout sets on the file: the one section with its headers and footers, and the settings of the pages. */
type Pages = Pick<IPropertiesOptions, 'sections' | 'evenAndOddHeaderAndFooters'>;

/**
 * The pages around the blocks:
 * - `plain`: no header and no page number.
 * - `book`: a first page with no header and no number, then the pages of a
 *   printed book. The header of a right page prints the meeting, and the
 *   header of a left page the municipality. The page number is at the bottom,
 *   in the outer corner, so the spine of a bound volume never hides it.
 */
export const LAYOUTS = {
    plain: (_head, children) => ({ sections: [{ properties: {}, children }] }),
    book: (head, children) => ({
        evenAndOddHeaderAndFooters: true,
        sections: [{
            properties: { titlePage: true },
            headers: {
                default: headerText(head.title, AlignmentType.LEFT),
                even: headerText(`ΠΡΑΚΤΙΚΑ ΣΥΝΕΔΡΙΑΣΗΣ · ${head.municipality}`, AlignmentType.RIGHT),
                first: new Header({ children: [] }),
            },
            footers: {
                default: pageNumber(AlignmentType.RIGHT),
                even: pageNumber(AlignmentType.LEFT),
                // The preview on screen (docx-preview) gives the first page the footer of the other pages when the file has no first footer.
                first: new Footer({ children: [] }),
            },
            children,
        }],
    }),
} satisfies Record<Layout, (head: DocumentData['head'], children: ISectionOptions['children']) => Pages>;
