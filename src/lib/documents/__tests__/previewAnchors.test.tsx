import { renderAsync } from 'docx-preview';
import { Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { block, blockAnchor, documentContext } from '../block';
import { renderDocument } from '../render';

// The preview window finds the start of a block by the anchor of the block in
// the pages that `docx-preview` draws. This test reads a real file with the
// real package: a version of the package that drops the anchors fails here.
describe('the anchors of a document in the preview (#1131)', () => {
    const blockOf = (type: string, render: () => Promise<(Paragraph | Table)[]>) => block({
        type, label: { el: type, en: type }, description: { el: type, en: type }, settings: {}, render,
    });
    const blocks = [
        blockOf('text', async () => [new Paragraph({ children: [new TextRun('Το κείμενο')] })]),
        blockOf('empty', async () => []),
        blockOf('table', async () => [new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('Το κελί')] })] })] })]),
    ];

    it('draws one element for the start of each block that prints, before the text of the block', async () => {
        const docx = await renderDocument(
            { name: 'Δοκιμή', layout: 'plain', blocks: [{ type: 'text' }, { type: 'empty' }, { type: 'table' }] },
            documentContext({}, { head: async () => ({ title: 'Συνεδρίαση', municipality: 'Δήμος' }) }),
            { blocks, anchors: true },
        );
        const pages = document.createElement('div');

        await renderAsync(new Uint8Array(docx), pages, undefined, { renderAltChunks: false });

        const start = (index: number) => pages.querySelector(`[id="${blockAnchor(index)}"]`);
        expect(start(0)?.parentElement?.textContent).toBe('Το κείμενο');
        expect(start(1)).toBeNull();
        expect(start(2)?.closest('td')?.textContent).toBe('Το κελί');
    });
});
