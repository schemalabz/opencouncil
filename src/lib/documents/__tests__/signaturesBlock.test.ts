import type { MinutesData, MinutesSigners } from '@/lib/minutes/types';
import { docxPart } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { BLOCKS } from '../blocks';
import { missingFixedValues, templateProblems } from '../catalog';
import { renderDocument } from '../render';
import { BUILT_IN_TEMPLATES, type DocumentTemplate } from '../templates';

const PRESIDENT = { title: 'Ο Πρόεδρος', name: 'Γεώργιος Παπαδόπουλος' };
const SECRETARY = { title: 'Γραμματέας', name: 'Μαρία Υπαλλήλου' };

function minutes(signers?: MinutesSigners): MinutesData {
    return {
        city: { name: 'Χανιά', name_municipality: 'Δήμος Χανίων', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', authorityType: 'municipality' },
        meeting: { id: 'meeting-1', cityId: 'chania', name: 'Τακτική Συνεδρίαση', dateTime: '2026-11-02T10:00:00.000Z' },
        administrativeBody: { name: 'Δημοτική Επιτροπή', type: 'committee' },
        councilComposition: null, absentMembers: null, preambleEntries: [], attendanceChanges: [],
        discussionOrderLabel: null, proceduralVotes: [], subjects: [], epilogueEntries: [],
        signers,
    };
}

const template: DocumentTemplate = { name: 'Πρακτικά', layout: 'plain', blocks: [{ type: 'signatures' }] };
const render = async (data: MinutesData) => docxPart(await renderDocument(template, documentContext({ minutes: data })));
/** The text of each table cell, each paragraph of text on its own line. */
const cells = (xml: string) => (xml.match(/<w:tc>.*?<\/w:tc>/g) ?? [])
    .map(cell => (cell.match(/<w:p>.*?<\/w:p>/g) ?? [])
        .map(paragraph => [...paragraph.matchAll(/<w:t[^>]*>(.*?)<\/w:t>/g)].map(run => run[1]).join(''))
        .filter(text => text.length > 0));

describe('the signature block of the minutes (#1050)', () => {
    it('is a block that a template can hold, with no setting', () => {
        expect(templateProblems(template)).toEqual([]);
        expect(BLOCKS.find(block => block.type === 'signatures')).toMatchObject({ settings: {} });
    });

    // G1: the minutes of each body end with the block.
    it('is the last block of the minutes of the code, and of no other document', () => {
        expect(BUILT_IN_TEMPLATES.minutes.blocks.at(-1)).toEqual({ type: 'signatures' });
        expect(BUILT_IN_TEMPLATES.transcript.blocks.map(block => block.type)).not.toContain('signatures');
    });

    // G1, G2 and G4: the block prints the title and the name that the minutes hold.
    it('prints the person who presided on the left and the secretary on the right, each with a title and a name', async () => {
        const xml = await render(minutes({ presiding: PRESIDENT, secretary: SECRETARY, missing: [] }));

        expect(cells(xml)).toEqual([
            ['Ο Πρόεδρος', 'Γεώργιος Παπαδόπουλος'],
            ['Γραμματέας', 'Μαρία Υπαλλήλου'],
        ]);
    });

    it('leaves empty lines for the signature between the title and the name', async () => {
        const xml = await render(minutes({ presiding: PRESIDENT, secretary: SECRETARY, missing: [] }));
        const [first = ''] = xml.match(/<w:tc>.*?<\/w:tc>/g) ?? [];
        const texts = (first.match(/<w:p>.*?<\/w:p>/g) ?? [])
            .map(paragraph => [...paragraph.matchAll(/<w:t[^>]*>(.*?)<\/w:t>/g)].map(run => run[1]).join(''));

        expect(texts).toEqual(['Ο Πρόεδρος', '', '', '', 'Γεώργιος Παπαδόπουλος']);
    });

    it('draws no border, and keeps a signer on one page', async () => {
        const xml = await render(minutes({ presiding: PRESIDENT, secretary: SECRETARY, missing: [] }));

        expect(xml).toContain('<w:cantSplit/>');
        expect(xml).not.toMatch(/<w:(top|bottom|left|right|insideH|insideV) w:val="single"/);
    });

    // G3: a body with no secretary.
    it('prints the president only for a body with no secretary, and names the secretary as missing', async () => {
        const data = minutes({ presiding: PRESIDENT, secretary: null, missing: ['secretary'] });

        expect(cells(await render(data))).toEqual([['Ο Πρόεδρος', 'Γεώργιος Παπαδόπουλος']]);
        expect(missingFixedValues(template, data)).toEqual(['secretary']);
    });

    it('prints nothing when the minutes name no signer, and names both as missing', async () => {
        const data = minutes({ presiding: null, secretary: null, missing: ['secretary', 'presidentName'] });

        expect(await render(data)).not.toContain('<w:tbl>');
        expect(missingFixedValues(template, data)).toEqual(['secretary', 'presidentName']);
    });

    it('prints nothing, and names nothing, for minutes that hold no signers', async () => {
        expect(await render(minutes())).not.toContain('<w:tbl>');
        expect(missingFixedValues(template, minutes())).toEqual([]);
    });

    it('names a missing value one time when a sentence and the block both print without it', () => {
        const data: MinutesData = {
            ...minutes({ presiding: null, secretary: SECRETARY, missing: ['presidingPerson'] }),
            fixedSentences: { invitation: { text: '', missing: [] }, quorumStart: { text: '', missing: ['presidingPerson'] } },
        };
        const both: DocumentTemplate = { ...template, blocks: [{ type: 'quorumStart' }, { type: 'signatures' }] };

        expect(missingFixedValues(both, data)).toEqual(['presidingPerson']);
    });

    // The card names a value only when the document of the body prints the block.
    it('names nothing for a template without the block', () => {
        const data = minutes({ presiding: PRESIDENT, secretary: null, missing: ['secretary'] });

        expect(missingFixedValues({ blocks: [{ type: 'subjects' }] }, data)).toEqual([]);
    });
});
