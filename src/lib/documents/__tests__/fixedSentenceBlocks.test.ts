import type { MinutesData, MinutesFixedSentences } from '@/lib/minutes/types';
import { docxPart } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { BLOCKS } from '../blocks';
import { missingFixedValues, templateProblems } from '../catalog';
import { renderDocument } from '../render';
import { BUILT_IN_TEMPLATES, type DocumentTemplate } from '../templates';

const INVITATION = 'Κατόπιν της πρόσκλησης του Προέδρου του Δημοτικού Συμβουλίου κ. Γεώργιος Παπαδόπουλος, συνήλθε.';
const QUORUM_START = 'Αφού διαπιστώθηκε η απαρτία, ο Πρόεδρος του Δημοτικού Συμβουλίου κ. Γεώργιος Παπαδόπουλος κήρυξε την έναρξη της συνεδρίασης.';

const sentences: MinutesFixedSentences = {
    invitation: { text: INVITATION, missing: ['invitationProtocol', 'meetingKind'] },
    quorumStart: { text: QUORUM_START, missing: ['sessionNumber', 'meetingKind'] },
};

function minutes(fixedSentences?: MinutesFixedSentences): MinutesData {
    return {
        city: { name: 'Χανιά', name_municipality: 'Δήμος Χανίων', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', authorityType: 'municipality' },
        meeting: { id: 'meeting-1', cityId: 'chania', name: 'Τακτική Συνεδρίαση', dateTime: '2026-12-10T16:00:00.000Z' },
        administrativeBody: { name: 'Δημοτικό Συμβούλιο', type: 'council' },
        councilComposition: null, absentMembers: null, preambleEntries: [], attendanceChanges: [],
        discussionOrderLabel: null, proceduralVotes: [], subjects: [], epilogueEntries: [],
        fixedSentences,
    };
}

const template = (...types: string[]): DocumentTemplate => ({ name: 'Πρακτικά', layout: 'plain', blocks: types.map(type => ({ type })) });
const paragraphs = (xml: string) => xml.match(/<w:p>.*?<\/w:p>/g) ?? [];
const render = async (types: string[], data: MinutesData) =>
    docxPart(await renderDocument(template(...types), documentContext({ minutes: data })));

describe('the blocks of the fixed sentences', () => {
    it('are blocks that a template can hold, with no setting', () => {
        expect(templateProblems(template('invitationParagraph', 'quorumStart'))).toEqual([]);
        for (const type of ['invitationParagraph', 'quorumStart']) {
            expect(BLOCKS.find(block => block.type === type)).toMatchObject({ settings: {} });
        }
    });

    it('print each sentence as one paragraph, in the order of the template', async () => {
        const xml = await render(['invitationParagraph', 'quorumStart'], minutes(sentences));

        const printed = paragraphs(xml).filter(paragraph => paragraph.includes(INVITATION) || paragraph.includes(QUORUM_START));
        expect(printed).toHaveLength(2);
        expect(printed[0]).toContain(INVITATION);
        expect(printed[1]).toContain(QUORUM_START);
        // The size of the body text, in half points.
        expect(printed[0]).toContain('<w:sz w:val="22"/>');
    });

    it('print only the sentence of the block that the template holds', async () => {
        const xml = await render(['quorumStart'], minutes(sentences));
        expect(xml).toContain(QUORUM_START);
        expect(xml).not.toContain(INVITATION);
    });

    it('print nothing for minutes that hold no sentence', async () => {
        const xml = await render(['invitationParagraph', 'quorumStart'], minutes());
        expect(xml).not.toMatch(/<w:t[ >]/);
    });

    // G6 and the snapshot of today's documents: a body gets the sentences only from a template of its own.
    it('are in no built-in template', () => {
        const builtIn = Object.values(BUILT_IN_TEMPLATES).flatMap(t => t.blocks.map(b => b.type));
        const withSentence = BLOCKS.filter(block => block.fixedSentence).map(block => block.type);
        expect(withSentence.sort()).toEqual(['invitationParagraph', 'quorumStart']);
        expect(builtIn.filter(type => withSentence.includes(type))).toEqual([]);
    });
});

describe('missingFixedValues', () => {
    it('names the missing values of the sentences that the template prints, each one time', () => {
        expect(missingFixedValues(template('minutesTitlePage', 'invitationParagraph', 'quorumStart'), sentences))
            .toEqual(['invitationProtocol', 'meetingKind', 'sessionNumber']);
    });

    it('names only the values of the sentence that the template prints', () => {
        expect(missingFixedValues(template('quorumStart', 'subjects'), sentences)).toEqual(['sessionNumber', 'meetingKind']);
    });

    it('names nothing for a template with no fixed sentence', () => {
        expect(missingFixedValues(BUILT_IN_TEMPLATES.minutes, sentences)).toEqual([]);
    });

    it('names nothing for minutes that hold no sentence', () => {
        expect(missingFixedValues(template('invitationParagraph'), undefined)).toEqual([]);
    });
});
