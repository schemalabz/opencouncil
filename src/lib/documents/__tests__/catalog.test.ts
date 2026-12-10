/** @jest-environment node */
import { block, neededBlocks } from '../block';
import { BLOCKS } from '../blocks';
import { blockCatalog, templateProblems } from '../catalog';
import { templateBlockSchema } from '@/lib/zod-schemas/documentTemplate';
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
// One form of this block links to the closing, and the other form does not.
const pages = block({
    type: 'pages',
    label: { el: 'Σελίδες', en: 'Pages' },
    description: { el: 'Η σελίδα του κλεισίματος.', en: 'The page of the closing.' },
    settings: {
        form: {
            label: { el: 'Μορφή', en: 'Form' },
            options: [
                { value: 'links', label: { el: 'Με σύνδεσμο', en: 'With a link' }, needs: ['closing'] },
                { value: 'plain', label: { el: 'Χωρίς σύνδεσμο', en: 'With no link' } },
            ],
        },
    },
    async render() { return []; },
});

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

    it('asks for the block that an option needs, only when the block prints with that option', () => {
        const needsClosing = ['Block 1: the block "pages" needs the block "closing" in the same document'];

        // The first option is the value of a template that holds none
        expect(templateProblems({ blocks: [{ type: 'pages' }] }, [closing, pages])).toEqual(needsClosing);
        expect(templateProblems({ blocks: [{ type: 'pages', settings: { form: 'links' } }] }, [closing, pages])).toEqual(needsClosing);
        expect(templateProblems({ blocks: [{ type: 'pages', settings: { form: 'plain' } }] }, [closing, pages])).toEqual([]);
        expect(templateProblems({ blocks: [{ type: 'pages' }, { type: 'closing' }] }, [closing, pages])).toEqual([]);
    });

    // Word prints «Error! Bookmark not defined.» for a line of the table whose subject is not in the file.
    it('refuses the table of subjects in a document without the subjects, and accepts the plain list there', () => {
        expect(templateProblems({ blocks: [{ type: 'subjectList' }] }))
            .toEqual(['Block 1: the block "subjectList" needs the block "subjects" in the same document']);
        expect(templateProblems({ blocks: [{ type: 'subjectList', settings: { form: 'list' } }] })).toEqual([]);
    });

    it('names a block that the document holds already, also with other settings', () => {
        expect(templateProblems({ blocks: [{ type: 'closing' }, { type: 'index' }, { type: 'closing', settings: { signer: 'secretary' } }] }, blocks))
            .toEqual(['Block 3: the document holds the block "closing" already']);
    });

    // A second copy of the subjects writes the bookmarks of the first, and a page link then has two targets.
    it('refuses two copies of the subjects', () => {
        expect(templateProblems({ blocks: [{ type: 'subjects' }, { type: 'subjects', settings: { decision: 'hide' } }] }))
            .toEqual(['Block 2: the document holds the block "subjects" already']);
    });
});

describe('neededBlocks', () => {
    it('gives the needs of the block, then the needs of the option of each choice, each block one time', () => {
        const both = { ...pages, needs: ['closing', 'index'] };

        expect(neededBlocks(index)).toEqual(['closing']);
        expect(neededBlocks(pages)).toEqual(['closing']);
        expect(neededBlocks(pages, { form: 'plain' })).toEqual([]);
        expect(neededBlocks(both, { form: 'links' })).toEqual(['closing', 'index']);
        expect(neededBlocks(both, { form: 'plain' })).toEqual(['closing', 'index']);
    });

    it('reads the descriptor that the template page gets, with no function', () => {
        const [descriptor] = JSON.parse(JSON.stringify(blockCatalog([pages])));

        expect(neededBlocks(descriptor, { form: 'links' })).toEqual(['closing']);
        expect(neededBlocks(descriptor, { form: 'plain' })).toEqual([]);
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

// A choice of a new block gets these checks with no change here.
describe('the settings of the blocks of the platform', () => {
    const choices = BLOCKS.flatMap(entry => Object.entries(entry.settings).map(([key, choice]) => ({ type: entry.type, key, choice })));

    it('gives a block of the platform a setting', () => {
        expect(choices).not.toEqual([]);
    });

    it.each(choices)('$type.$key: the template page can store each option, and no two options have one value', ({ type, key, choice }) => {
        const values = choice.options.map(option => option.value);
        // The other blocks stand in the document for a block that needs one of them.
        const others = BLOCKS.filter(entry => entry.type !== type).map(entry => ({ type: entry.type }));

        expect(new Set(values).size).toBe(values.length);
        for (const value of values) {
            expect(templateBlockSchema.safeParse({ type, settings: { [key]: value } }).success).toBe(true);
            expect(templateProblems({ blocks: [{ type, settings: { [key]: value } }, ...others] })).toEqual([]);
        }
    });

    // The first option is the document of a template that holds no value, so the default documents hold none.
    it.each(Object.values(BUILT_IN_TEMPLATES))('holds no setting in the default document «$name»', template => {
        expect(template.blocks.filter(entry => 'settings' in entry)).toEqual([]);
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
