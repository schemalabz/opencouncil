/** @jest-environment node */
import { block } from '../block';
import { BLOCKS } from '../blocks';
import { blockCatalog, templateProblems } from '../catalog';
import { BUILT_IN_TEMPLATES, MINUTES_TEMPLATE, TRANSCRIPT_TEMPLATE, templateOf } from '../templates';

const closing = block({
    type: 'closing',
    label: { el: 'Κλείσιμο', en: 'Closing' },
    description: { el: 'Η υπογραφή στο τέλος.', en: 'The signature at the end.' },
    settings: {
        signer: {
            label: { el: 'Υπογράφει', en: 'Signed by' },
            options: [
                { value: 'president', label: { el: 'Ο Πρόεδρος', en: 'The president' } },
                { value: 'secretary', label: { el: 'Ο Γραμματέας', en: 'The secretary' } },
            ],
        },
    },
    async render() { return []; },
});
const index = block({
    type: 'index',
    label: { el: 'Ευρετήριο', en: 'Index' },
    description: { el: 'Οι σελίδες των θεμάτων.', en: 'The pages of the subjects.' },
    settings: {},
    needs: ['closing'],
    async render() { return []; },
});
const blocks = [closing, index];

describe('templateProblems', () => {
    it.each([MINUTES_TEMPLATE, TRANSCRIPT_TEMPLATE])('finds no fault in the template «$name»', template => {
        expect(templateProblems(template)).toEqual([]);
    });

    it('names a block that does not exist, by its place in the document', () => {
        expect(templateProblems({ blocks: [{ type: 'closing' }, { type: 'signatures' }] }, blocks))
            .toEqual(['Block 2: the block "signatures" does not exist']);
    });

    it('names a value that is not an option, and a setting that the block does not have', () => {
        expect(templateProblems({ blocks: [{ type: 'closing', settings: { signer: 'mayor' } }] }, blocks))
            .toEqual(['Block 1: "mayor" is not an option of the setting "signer" of the block "closing"']);
        expect(templateProblems({ blocks: [{ type: 'closing', settings: { seal: 'yes' } }] }, blocks))
            .toEqual(['Block 1: The block "closing" has no setting "seal"']);
    });

    it('names a block without the block that it needs, wherever the needed block stands', () => {
        expect(templateProblems({ blocks: [{ type: 'index' }] }, blocks))
            .toEqual(['Block 1: the block "index" needs the block "closing" in the same document']);
        expect(templateProblems({ blocks: [{ type: 'index' }, { type: 'closing' }] }, blocks)).toEqual([]);
    });

    // Word prints «Error! Bookmark not defined.» for a line of the table whose subject is not in the file.
    it('refuses the table of subjects in a document without the subjects', () => {
        expect(templateProblems({ blocks: [{ type: 'subjectList' }] }))
            .toEqual(['Block 1: the block "subjectList" needs the block "subjects" in the same document']);
    });
});

describe('blockCatalog', () => {
    it('describes each block as data: no function goes to the browser', () => {
        const catalog = blockCatalog(blocks);

        expect(catalog).toEqual([
            { type: 'closing', label: closing.label, description: closing.description, settings: closing.settings, needs: [] },
            { type: 'index', label: index.label, description: index.description, settings: {}, needs: ['closing'] },
        ]);
        expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog);
    });

    it('lists every block of the platform, so a new block shows on the template page with no other change', () => {
        expect(blockCatalog().map(entry => entry.type)).toEqual(BLOCKS.map(entry => entry.type));
    });
});

describe('templateOf', () => {
    it.each(['minutes', 'transcript'] as const)('gives a send with no template the document of its kind: %s', kind => {
        expect(templateOf(kind, null)).toBe(BUILT_IN_TEMPLATES[kind]);
        expect(templateOf(kind, undefined)).toBe(BUILT_IN_TEMPLATES[kind]);
    });

    it('gives a send its stored template, whatever its kind', () => {
        const stored = { name: 'Πρακτικά Επιτροπής', layout: 'plain' as const, blocks: [{ type: 'rollCall' }, { type: 'subjects', settings: {} }] };

        expect(templateOf('minutes', stored)).toEqual(stored);
    });

    it('refuses stored blocks that are not a list of blocks', () => {
        expect(() => templateOf('minutes', { name: 'x', layout: 'plain', blocks: { type: 'rollCall' } })).toThrow();
        expect(() => templateOf('minutes', { name: 'x', layout: 'plain', blocks: [] })).toThrow();
        expect(() => templateOf('minutes', { name: 'x', layout: 'plain', blocks: [{ settings: {} }] })).toThrow();
    });

    it('refuses a stored layout that does not exist', () => {
        expect(() => templateOf('minutes', { name: 'x', layout: 'landscape', blocks: [{ type: 'rollCall' }] })).toThrow();
    });
});
