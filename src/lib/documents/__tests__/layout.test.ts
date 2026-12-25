/** @jest-environment node */
import { councilWithAbsentPresident } from '@/lib/minutes/__tests__/rollCallFixtures';
import { docxParts } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { LAYOUT_NAMES, type Layout } from '../layouts';
import { renderDocument } from '../render';

/** The XML parts of a document with one block, for a layout. */
const partsOf = async (layout: Layout) => docxParts(await renderDocument(
    { name: 'Δοκιμή', layout, blocks: [{ type: 'rollCall' }] },
    documentContext({ minutes: councilWithAbsentPresident() }),
));
const paths = (parts: Record<string, string>, kind: 'header' | 'footer') =>
    Object.keys(parts).filter(path => new RegExp(`^word/${kind}\\d+\\.xml$`).test(path));
/** The parts of a kind that print the number of the page. */
const withPageNumber = (parts: Record<string, string>, kind: 'header' | 'footer') =>
    paths(parts, kind).filter(path => /<w:instrText[^>]*>PAGE<\/w:instrText>/.test(parts[path]));

describe('the page layouts', () => {
    it('renders each layout that a template can name', async () => {
        for (const layout of LAYOUT_NAMES) {
            expect((await partsOf(layout))['word/document.xml']).toContain('ΠΡΟΕΔΡΟΣ: ');
        }
    });

    it('plain: no header, no footer, no page number', async () => {
        const parts = await partsOf('plain');
        expect(paths(parts, 'header')).toEqual([]);
        expect(paths(parts, 'footer')).toEqual([]);
    });

    it('book: the page number is in the headers, and the first page has its own empty header', async () => {
        const parts = await partsOf('book');
        expect(withPageNumber(parts, 'header')).toHaveLength(2);
        expect(paths(parts, 'header')).toHaveLength(3);
        expect(paths(parts, 'footer')).toEqual([]);
        expect(parts['word/document.xml']).toContain('<w:titlePg/>');
    });

    describe('pageNumber (#1133)', () => {
        it('has no header, and one footer with the page number at the right', async () => {
            const parts = await partsOf('pageNumber');
            expect(paths(parts, 'header')).toEqual([]);

            const [footer, ...others] = withPageNumber(parts, 'footer');
            expect(others).toEqual([]);
            expect(parts[footer]).toContain('<w:jc w:val="right"/>');
        });

        it('gives the first page a footer of its own, with no number and no text', async () => {
            const parts = await partsOf('pageNumber');
            const document = parts['word/document.xml'];
            /** The footer part that the section names for a kind of page. */
            const footerOf = (type: 'default' | 'first') => {
                const id = document.match(new RegExp(`<w:footerReference w:type="${type}" r:id="([^"]+)"`))?.[1];
                const target = parts['word/_rels/document.xml.rels'].match(new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`))?.[1];
                return parts[`word/${target}`];
            };

            expect(document).toContain('<w:titlePg/>');
            expect(paths(parts, 'footer')).toHaveLength(2);
            expect(footerOf('default')).toMatch(/<w:instrText[^>]*>PAGE<\/w:instrText>/);
            expect(footerOf('first')).toBeDefined();
            expect(footerOf('first')).not.toMatch(/<w:instrText|<w:t[ >]/);
        });

        it('prints the same footer on left and right pages: the even-page setting of the file is off', async () => {
            expect((await partsOf('pageNumber'))['word/settings.xml']).not.toMatch(/<w:evenAndOddHeaders(\/>| w:val="true")/);
            expect((await partsOf('book'))['word/settings.xml']).toContain('<w:evenAndOddHeaders/>');
        });
    });
});
