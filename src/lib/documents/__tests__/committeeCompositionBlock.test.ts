import type { MinutesCommitteeComposition, MinutesData } from '@/lib/minutes/types';
import { docxPart } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { BLOCKS } from '../blocks';
import { templateProblems } from '../catalog';
import { renderDocument } from '../render';
import { BUILT_IN_TEMPLATES, type DocumentTemplate } from '../templates';

const composition: MinutesCommitteeComposition = {
    president: { personId: 'p', name: 'Προεδρίδης Σταύρος', office: 'Αντιδήμαρχος Τεχνικών Υπηρεσιών' },
    regularMembers: [{ personId: 'm1', name: 'Αλφαίου Ιωάννα' }, { personId: 'm2', name: 'Χριστοφορίδου-Βητά Θέκλα' }],
    substituteMembers: [{ personId: 's1', name: 'Γαμμά Ευσταθία' }, { personId: 's2', name: 'Παπαϊωάννου Αριάδνη' }],
};

function minutes(committeeComposition?: MinutesCommitteeComposition | null): MinutesData {
    return {
        city: { name: 'Ζωγράφου', name_municipality: 'Δήμος Ζωγράφου', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', authorityType: 'municipality' },
        meeting: { id: 'meeting-1', cityId: 'zografou', name: 'Τακτική Συνεδρίαση', dateTime: '2026-12-16T18:00:00.000Z' },
        administrativeBody: { name: 'Δημοτική Επιτροπή', type: 'committee' },
        councilComposition: null, absentMembers: null, preambleEntries: [], attendanceChanges: [],
        discussionOrderLabel: null, proceduralVotes: [], subjects: [], epilogueEntries: [],
        committeeComposition,
    };
}

const template: DocumentTemplate = { name: 'Πρακτικά ΔΕ', layout: 'plain', blocks: [{ type: 'committeeComposition' }] };
const render = async (data: MinutesData) => docxPart(await renderDocument(template, documentContext({ minutes: data })));
/** The text of each paragraph that prints text, in the order of the document. */
const lines = (xml: string) => (xml.match(/<w:p>.*?<\/w:p>/g) ?? [])
    .map(paragraph => [...paragraph.matchAll(/<w:t[^>]*>(.*?)<\/w:t>/g)].map(run => run[1]).join(''))
    .filter(text => text.length > 0);

describe('the block of the full composition of a committee (#1152)', () => {
    it('is a block that a template can hold, with no setting', () => {
        expect(templateProblems(template)).toEqual([]);
        expect(BLOCKS.find(block => block.type === 'committeeComposition')).toMatchObject({ settings: {} });
    });

    // G1 and G4, from the data to the page
    it('prints the heading, then one line for each group: capitals with no accent, commas between the names', async () => {
        const xml = await render(minutes(composition));

        expect(lines(xml)).toEqual([
            'ΜΕΛΗ ΔΗΜΟΤΙΚΗΣ ΕΠΙΤΡΟΠΗΣ',
            'ΠΡΟΕΔΡΟΣ: ΠΡΟΕΔΡΙΔΗΣ ΣΤΑΥΡΟΣ (ΑΝΤΙΔΗΜΑΡΧΟΣ ΤΕΧΝΙΚΩΝ ΥΠΗΡΕΣΙΩΝ)',
            'ΤΑΚΤΙΚΑ: ΑΛΦΑΙΟΥ ΙΩΑΝΝΑ, ΧΡΙΣΤΟΦΟΡΙΔΟΥ-ΒΗΤΑ ΘΕΚΛΑ.',
            'ΑΝΑΠΛΗΡΩΜΑΤΙΚΑ: ΓΑΜΜΑ ΕΥΣΤΑΘΙΑ, ΠΑΠΑΪΩΑΝΝΟΥ ΑΡΙΑΔΝΗ.',
        ]);
        // The size of the body text, in half points.
        expect(xml).toContain('<w:sz w:val="22"/>');
    });

    it('prints the name alone for a president with no office in the city', async () => {
        const xml = await render(minutes({ ...composition, president: { personId: 'p', name: 'Προεδρίδης Σταύρος', office: null } }));
        expect(lines(xml)[1]).toBe('ΠΡΟΕΔΡΟΣ: ΠΡΟΕΔΡΙΔΗΣ ΣΤΑΥΡΟΣ');
    });

    it('does not print a line with no name', async () => {
        expect(lines(await render(minutes({ ...composition, president: null, substituteMembers: [] })))).toEqual([
            'ΜΕΛΗ ΔΗΜΟΤΙΚΗΣ ΕΠΙΤΡΟΠΗΣ',
            'ΤΑΚΤΙΚΑ: ΑΛΦΑΙΟΥ ΙΩΑΝΝΑ, ΧΡΙΣΤΟΦΟΡΙΔΟΥ-ΒΗΤΑ ΘΕΚΛΑ.',
        ]);
    });

    it.each([
        ['a committee with no member on the date', { president: null, regularMembers: [], substituteMembers: [] }],
        ['a body that is not a committee', null],
        ['minutes that hold no composition', undefined],
    ])('prints nothing for %s', async (_case, held) => {
        expect(lines(await render(minutes(held)))).toEqual([]);
    });

    // G5: the documents of today hold no such block. `sameDocument.test.ts` holds their pages.
    it('is in no built-in template', () => {
        const builtIn = Object.values(BUILT_IN_TEMPLATES).flatMap(t => t.blocks.map(b => b.type));
        expect(builtIn).not.toContain('committeeComposition');
    });
});
