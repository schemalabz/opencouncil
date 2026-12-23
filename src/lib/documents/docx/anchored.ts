import { BookmarkEnd, BookmarkStart, FileChild, bookmarkUniqueNumericId, type IContext, type IXmlableObject } from 'docx';
import type { DocxElement } from '../block';

const PARAGRAPH = 'w:p';

/** The first paragraph of a part of the document, in the order of the print. For a table: the first paragraph of its first cell. */
function firstParagraph(node: unknown): Record<string, unknown> | undefined {
    if (Array.isArray(node)) {
        for (const child of node) {
            const found = firstParagraph(child);
            if (found) return found;
        }
        return undefined;
    }
    if (typeof node !== 'object' || node === null) return undefined;
    if (PARAGRAPH in node) return node;
    return firstParagraph(Object.values(node));
}

/**
 * A paragraph or a table with an empty bookmark at its start. The bookmark
 * goes in when the library writes the element, because the library gives no
 * way to add one to a table that a block made already.
 *
 * The bookmark is in a paragraph, not between two elements of the body: the
 * preview (`docx-preview`) reads a bookmark only there.
 *
 * Use it for an element of the body of a document with one section only. The
 * library finds the last paragraph of a section, and the width of a table,
 * through the element itself, and this wrapper is not that element.
 */
export class Anchored extends FileChild {
    constructor(private readonly element: DocxElement, private readonly name: string) {
        super(PARAGRAPH);
    }

    prepForXml(context: IContext): IXmlableObject | undefined {
        const xml = this.element.prepForXml(context);
        const paragraph = firstParagraph(xml);
        if (paragraph) {
            const held: unknown = paragraph[PARAGRAPH];
            // An empty paragraph holds an object here, not a list
            const content: unknown[] = Array.isArray(held) ? held : [];
            const first: unknown = content[0];
            // The properties of a paragraph stay first: Word refuses a paragraph with anything before them
            const start = typeof first === 'object' && first !== null && 'w:pPr' in first ? 1 : 0;
            const id = bookmarkUniqueNumericId();
            paragraph[PARAGRAPH] = [
                ...content.slice(0, start),
                new BookmarkStart(this.name, id).prepForXml(context),
                new BookmarkEnd(id).prepForXml(context),
                ...content.slice(start),
            ];
        }
        return xml;
    }
}
