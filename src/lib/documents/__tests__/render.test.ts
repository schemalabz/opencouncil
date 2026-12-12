/** @jest-environment node */
import { Paragraph, TextRun } from 'docx';
import { docxPart } from '../../../../tests/helpers/docx';
import { block, documentContext, type DocumentContext, type DocumentData } from '../block';
import { BLOCKS } from '../blocks';
import { renderDocument } from '../render';
import { MINUTES_TEMPLATE, TRANSCRIPT_TEMPLATE, type DocumentTemplate } from '../templates';

const head = { title: 'Δημοτικό Συμβούλιο · 12η Τακτική', municipality: 'Δήμος Άργους' };

/** A context that holds the head only: a block that reads another part fails the test. */
function contextOf(load: Partial<DocumentContext> = {}): DocumentContext {
    return documentContext({}, { head: async () => head, ...load });
}

// A block as a contributor adds one: its choices, and what it prints for each value.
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
    async render(_context, { signer }) {
        const line = { president: 'Ο ΠΡΟΕΔΡΟΣ', secretary: 'Ο ΓΡΑΜΜΑΤΕΑΣ' }[signer];
        return [new Paragraph({ children: [new TextRun(line)] })];
    },
});

const templateOf = (...blocks: DocumentTemplate['blocks']): DocumentTemplate => ({ name: 'Δοκιμή', layout: 'plain', blocks });
const render = async (template: DocumentTemplate, context = contextOf()) => docxPart(await renderDocument(template, context, [...BLOCKS, closing]));

describe('renderDocument', () => {
    it('prints a block with the first option when the template holds no value', async () => {
        expect(await render(templateOf({ type: 'closing' }))).toContain('Ο ΠΡΟΕΔΡΟΣ');
    });

    it('prints a block with the value that the template holds', async () => {
        const xml = await render(templateOf({ type: 'closing', settings: { signer: 'secretary' } }));

        expect(xml).toContain('Ο ΓΡΑΜΜΑΤΕΑΣ');
        expect(xml).not.toContain('Ο ΠΡΟΕΔΡΟΣ');
    });

    it('prints the blocks in the order of the template, and a block as many times as the template names it', async () => {
        const xml = await render(templateOf(
            { type: 'closing', settings: { signer: 'secretary' } },
            { type: 'closing' },
            { type: 'closing', settings: { signer: 'secretary' } },
        ));

        expect(xml.match(/Ο ΓΡΑΜΜΑΤΕΑΣ|Ο ΠΡΟΕΔΡΟΣ/g)).toEqual(['Ο ΓΡΑΜΜΑΤΕΑΣ', 'Ο ΠΡΟΕΔΡΟΣ', 'Ο ΓΡΑΜΜΑΤΕΑΣ']);
    });

    it('refuses a value that is not an option of the choice', async () => {
        await expect(render(templateOf({ type: 'closing', settings: { signer: 'mayor' } })))
            .rejects.toThrow('"mayor" is not an option of the setting "signer" of the block "closing"');
    });

    it('refuses a block that does not exist', async () => {
        await expect(render(templateOf({ type: 'signatures' }))).rejects.toThrow('names the block "signatures", which does not exist');
    });

    it('writes the meeting and the name of the template in the properties of the file', async () => {
        const core = await docxPart(await renderDocument(templateOf(), contextOf()), 'docProps/core.xml');

        expect(core).toContain(`<dc:title>${head.title}</dc:title>`);
        expect(core).toContain('<dc:description>Δοκιμή</dc:description>');
        expect(core).toContain('<dc:creator>OpenCouncil</dc:creator>');
        expect(core).toContain('<cp:lastModifiedBy>OpenCouncil</cp:lastModifiedBy>');
    });
});

describe('the document context', () => {
    it('loads a part one time for the whole document', async () => {
        const minutes = jest.fn(async () => ({ discussionOrderLabel: '2, 1', preambleEntries: [], epilogueEntries: [] }) as unknown as DocumentData['minutes']);

        const xml = await render(templateOf({ type: 'discussionOrder' }, { type: 'preamble' }, { type: 'epilogue' }), contextOf({ minutes }));

        expect(xml).toContain('2, 1');
        expect(minutes).toHaveBeenCalledTimes(1);
    });

    it('does not load a part that no block of the template reads', async () => {
        const minutes = jest.fn();
        const transcript = jest.fn();

        await render(templateOf({ type: 'closing' }), contextOf({ minutes, transcript }));

        expect(minutes).not.toHaveBeenCalled();
        expect(transcript).not.toHaveBeenCalled();
    });

    it('takes the head from the minutes that the caller holds', async () => {
        const minutes = { meeting: { name: head.title }, city: { name_municipality: head.municipality } } as DocumentData['minutes'];

        expect(await documentContext({ minutes }).head()).toEqual(head);
    });

    it('takes the head from the transcript that the caller holds, with the title that the minutes carry', async () => {
        const transcript = {
            meeting: {
                name: null, name_en: null, kind: 'ordinary', urgent: false, sessionNumber: 12,
                dateTime: new Date('2026-07-21T15:30:00.000Z'),
                administrativeBody: { name: 'Δημοτικό Συμβούλιο', name_en: 'City Council' },
            },
            city: { name_municipality: head.municipality, timezone: 'Europe/Athens' },
        } as unknown as DocumentData['transcript'];

        expect(await documentContext({ transcript }).head()).toEqual({ ...head, title: `${head.title} · 21/07/2026` });
    });
});

describe('the list of blocks', () => {
    it('gives each block its own type', () => {
        const types = BLOCKS.map(candidate => candidate.type);

        expect(new Set(types).size).toBe(types.length);
    });

    it.each([MINUTES_TEMPLATE, TRANSCRIPT_TEMPLATE])('holds every block of the template «$name»', template => {
        const types = BLOCKS.map(candidate => candidate.type);

        expect(template.blocks.filter(({ type }) => !types.includes(type))).toEqual([]);
    });
});
