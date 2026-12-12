import { Header, PageNumber, Paragraph, Tab, TabStopPosition, TabStopType, TextRun, type IPropertiesOptions, type ISectionOptions } from 'docx';
import type { DocumentData } from '../block';

const HEADER_STYLE = { size: 16 /* 8pt */, color: '888888' };

/** What a layout sets on the file: the one section with its headers, and the settings of the pages. */
type Pages = Pick<IPropertiesOptions, 'sections' | 'evenAndOddHeaderAndFooters'>;

/**
 * The pages around the blocks:
 * - `plain`: no header.
 * - `book`: a first page with no header, then the header of a printed book.
 *   A right page prints the meeting and the page number, a left page the page
 *   number and the municipality.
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
} satisfies Record<string, (head: DocumentData['head'], children: ISectionOptions['children']) => Pages>;

export type Layout = keyof typeof LAYOUTS;
