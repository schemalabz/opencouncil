import { AlignmentType, Footer, Header, PageNumber, Paragraph, Tab, TabStopPosition, TabStopType, TextRun, type IPropertiesOptions, type ISectionOptions } from 'docx';
import type { DocumentData } from '../block';
import type { Layout } from '../layouts';
import { FONT_SIZE } from './style';

const HEADER_STYLE = { size: 16 /* 8pt */, color: '888888' };

/** What a layout sets on the file: the one section with its headers and footers, and the settings of the pages. */
type Pages = Pick<IPropertiesOptions, 'sections' | 'evenAndOddHeaderAndFooters'>;

/**
 * The pages around the blocks:
 * - `plain`: no header and no page number.
 * - `book`: a first page with no header, then the header of a printed book.
 *   A right page prints the meeting and the page number, a left page the page
 *   number and the municipality.
 * - `pageNumber`: no header. A first page with no number, then the page number
 *   at the bottom right of each page.
 */
export const LAYOUTS = {
    plain: (_head, children) => ({ sections: [{ properties: {}, children }] }),
    book: (head, children) => ({
        evenAndOddHeaderAndFooters: true,
        sections: [{
            properties: { titlePage: true },
            headers: {
                default: new Header({
                    children: [new Paragraph({
                        tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }],
                        children: [
                            new TextRun({ children: [head.title], ...HEADER_STYLE }),
                            new TextRun({ children: [new Tab(), PageNumber.CURRENT], ...HEADER_STYLE }),
                        ],
                    })],
                }),
                even: new Header({
                    children: [new Paragraph({
                        tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }],
                        children: [
                            new TextRun({ children: [PageNumber.CURRENT], ...HEADER_STYLE }),
                            new TextRun({ children: [new Tab(), `ΠΡΑΚΤΙΚΑ ΣΥΝΕΔΡΙΑΣΗΣ · ${head.municipality}`], ...HEADER_STYLE }),
                        ],
                    })],
                }),
                first: new Header({ children: [] }),
            },
            children,
        }],
    }),
    pageNumber: (_head, children) => ({
        sections: [{
            properties: { titlePage: true },
            footers: {
                default: new Footer({
                    children: [new Paragraph({
                        alignment: AlignmentType.RIGHT,
                        children: [new TextRun({ children: [PageNumber.CURRENT], size: FONT_SIZE.BODY })],
                    })],
                }),
                // The preview on screen (docx-preview) gives the first page the footer of the other pages when the file has no first footer.
                first: new Footer({ children: [] }),
            },
            children,
        }],
    }),
} satisfies Record<Layout, (head: DocumentData['head'], children: ISectionOptions['children']) => Pages>;
