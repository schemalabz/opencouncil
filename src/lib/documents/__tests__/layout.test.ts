/** @jest-environment node */
import { councilWithAbsentPresident } from '@/lib/minutes/__tests__/rollCallFixtures';
import { docxParts } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import type { Layout } from '../layouts';
import { renderDocument } from '../render';

/** The XML parts of a document with one block, for a layout. */
const partsOf = async (layout: Layout) => docxParts(await renderDocument(
    { name: 'Δοκιμή', layout, blocks: [{ type: 'rollCall' }] },
    documentContext({ minutes: councilWithAbsentPresident() }),
));
/** The header or the footer that the section names for a kind of page. */
function partFor(parts: Record<string, string>, kind: 'header' | 'footer', page: 'default' | 'even' | 'first') {
    const id = parts['word/document.xml'].match(new RegExp(`<w:${kind}Reference w:type="${page}" r:id="([^"]+)"`))?.[1];
    const target = parts['word/_rels/document.xml.rels'].match(new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`))?.[1];
    return parts[`word/${target}`];
}
const PAGE_NUMBER = /<w:instrText[^>]*>PAGE<\/w:instrText>/;

describe('the page layouts', () => {
    it('plain: no header, no footer', async () => {
        expect(Object.keys(await partsOf('plain')).filter(path => /^word\/(header|footer)/.test(path))).toEqual([]);
    });

    it('book: the page number is at the bottom, at the right of a right page and at the left of a left page', async () => {
        const parts = await partsOf('book');

        expect(parts['word/settings.xml']).toContain('<w:evenAndOddHeaders/>');
        expect(partFor(parts, 'footer', 'default')).toMatch(PAGE_NUMBER);
        expect(partFor(parts, 'footer', 'default')).toContain('<w:jc w:val="right"/>');
        expect(partFor(parts, 'footer', 'even')).toMatch(PAGE_NUMBER);
        expect(partFor(parts, 'footer', 'even')).toContain('<w:jc w:val="left"/>');
    });

    it('book: the headers hold the text and no page number', async () => {
        const parts = await partsOf('book');

        expect(partFor(parts, 'header', 'even')).toContain('ΠΡΑΚΤΙΚΑ ΣΥΝΕΔΡΙΑΣΗΣ · ');
        expect(partFor(parts, 'header', 'default')).toMatch(/<w:t[ >]/);
        expect(partFor(parts, 'header', 'even')).not.toMatch(PAGE_NUMBER);
        expect(partFor(parts, 'header', 'default')).not.toMatch(PAGE_NUMBER);
    });

    it('book: the first page has a header and a footer of its own, both empty', async () => {
        const parts = await partsOf('book');

        expect(parts['word/document.xml']).toContain('<w:titlePg/>');
        for (const kind of ['header', 'footer'] as const) {
            expect(partFor(parts, kind, 'first')).toBeDefined();
            expect(partFor(parts, kind, 'first')).not.toMatch(/<w:instrText|<w:t[ >]/);
        }
    });
});
