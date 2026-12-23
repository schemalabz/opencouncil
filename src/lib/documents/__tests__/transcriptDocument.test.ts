import { MeetingDataForExport } from '@/lib/export/meetings';
import { roleTitlesFor } from '../../../../tests/helpers/catalog';
import { docxPart } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { renderDocument } from '../render';
import { TRANSCRIPT_TEMPLATE } from '../templates';

const roleText = roleTitlesFor('el');

const meetingDate = new Date('2024-06-15T18:00:00.000Z');

function councilRole(overrides: Record<string, unknown>) {
    return {
        id: 'role-council',
        personId: 'person-1',
        cityId: null,
        partyId: null,
        party: null,
        administrativeBodyId: 'council',
        administrativeBody: { type: 'council' },
        isHead: false,
        name: null,
        name_en: null,
        startDate: null,
        endDate: null,
        rank: null,
        ...overrides,
    };
}

function makeData(roles: Record<string, unknown>[]): MeetingDataForExport {
    return {
        city: {
            name_municipality: 'Δήμος Ζωγράφου',
            timezone: 'Europe/Athens',
            realm: 'greece',
        },
        meeting: {
            id: 'meeting-1',
            cityId: 'city-1',
            name: 'Τακτική Συνεδρίαση',
            dateTime: meetingDate,
        },
        people: [{
            id: 'person-1',
            name: 'Γιώργος Παπαδόπουλος',
            name_short: 'Γ. Παπαδόπουλος',
            roles,
        }],
        transcript: [{
            id: 'segment-1',
            startTimestamp: 12,
            speakerTag: { personId: 'person-1', label: 'SPEAKER_00' },
            utterances: [{ text: 'Καλησπέρα σας.' }],
        }],
    } as unknown as MeetingDataForExport;
}

async function documentXml(data: MeetingDataForExport): Promise<string> {
    return docxPart(await renderDocument(TRANSCRIPT_TEMPLATE, documentContext({ transcript: { ...data, roleTitles: roleText } })));
}

describe('transcript speaker line', () => {
    it('labels an independent councillor whose membership role has no name', async () => {
        const xml = await documentXml(makeData([councilRole({})]));

        expect(xml).toContain('Γ. Παπαδόπουλος');
        expect(xml).toContain('>Ανεξάρτητος Δημοτικός Σύμβουλος </w:t>');
        expect(xml).not.toContain('null');
    });

    it('shows the party, not the independent label, for a party member', async () => {
        const party = { id: 'party-1', name: 'Δημοτική Κίνηση', name_short: 'ΔΚ' };
        const xml = await documentXml(makeData([
            councilRole({}),
            councilRole({ id: 'role-party', administrativeBodyId: null, administrativeBody: null, partyId: party.id, party, isHead: true }),
        ]));

        expect(xml).toContain('(ΔΚ, Επικεφαλής)');
        expect(xml).not.toContain('Ανεξάρτητος');
        expect(xml).not.toContain('null');
    });

    // #1153 changes the minutes of a committee only. The transcript document keeps the label.
    it('keeps «Επικεφαλής» for a party leader who is a member of a committee', async () => {
        const party = { id: 'party-1', name: 'Δημοτική Κίνηση', name_short: 'ΔΚ' };
        const xml = await documentXml(makeData([
            councilRole({ id: 'role-committee', administrativeBodyId: 'committee', administrativeBody: { type: 'committee' }, name: 'Αντιπρόεδρος' }),
            councilRole({ id: 'role-party', administrativeBodyId: null, administrativeBody: null, partyId: party.id, party, isHead: true }),
        ]));

        expect(xml).toContain('(ΔΚ, Επικεφαλής)');
        expect(xml).not.toContain('Αντιπρόεδρος');
    });

    it('titles a president whose head role has no name', async () => {
        const party = { id: 'party-1', name: 'Νέα Πορεία', name_short: 'ΝΠ' };
        const xml = await documentXml(makeData([
            councilRole({ isHead: true }),
            councilRole({ id: 'role-party', administrativeBodyId: null, administrativeBody: null, partyId: party.id, party }),
        ]));

        expect(xml).toContain('>Γ. Παπαδόπουλος (ΝΠ) </w:t>');
        expect(xml).toContain('>Πρόεδρος </w:t>');
        expect(xml).not.toContain('null');
    });

    it('shows a named role', async () => {
        const xml = await documentXml(makeData([councilRole({ name: 'Πρόεδρος Δημοτικού Συμβουλίου', isHead: true })]));

        expect(xml).toContain('Πρόεδρος Δημοτικού Συμβουλίου');
    });
});
