/** @jest-environment node */
const mockGetCouncilMeeting = jest.fn();
const mockGetTranscript = jest.fn();
const mockGetCity = jest.fn();
const mockGetPeopleOfCityForContent = jest.fn();
jest.mock('@/lib/db/meetings', () => ({ getCouncilMeeting: (...a: unknown[]) => mockGetCouncilMeeting(...a) }));
jest.mock('@/lib/db/transcript', () => ({ getTranscript: (...a: unknown[]) => mockGetTranscript(...a) }));
jest.mock('@/lib/db/cities', () => ({ getCity: (...a: unknown[]) => mockGetCity(...a) }));
jest.mock('@/lib/db/people', () => ({ getPeopleOfCityForContent: (...a: unknown[]) => mockGetPeopleOfCityForContent(...a) }));
// The body of these tests has no template of its own: it prints the transcript as the code defines it.
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: { documentSendSetting: { findFirst: jest.fn().mockResolvedValue(null) } } }));
// The transcript reads no minutes. The mock keeps the database client out of this suite.
jest.mock('@/lib/minutes/getMinutesData', () => ({ getMinutesData: jest.fn() }));
// The real catalog of the locale the code asks for.
jest.mock('next-intl/server', () => ({
    getTranslations: (o: { locale: string; namespace: string }) =>
        jest.requireActual('../../../../tests/helpers/catalog').getTranslationsFromCatalog(o),
}));

import { generateMeetingDocxBuffer, generateMinutesDocxBuffer, generateMinutesDocxWithAnchors } from '../meetings-server';
import { councilWithAbsentPresident } from '@/lib/minutes/__tests__/rollCallFixtures';
import { docxPart } from '../../../../tests/helpers/docx';
import { NotFoundError } from '@/lib/api/errors';
import prisma from '@/lib/db/prisma';
import { MINUTES_TEMPLATE } from '@/lib/documents/templates';

const chair = {
    id: 'p1', name: 'Marie Dupont', name_short: 'M. Dupont',
    roles: [{
        id: 'chair', personId: 'p1', cityId: null, partyId: null, party: null,
        administrativeBodyId: 'council', administrativeBody: { type: 'council' },
        isHead: true, name: null, name_en: null, startDate: null, endDate: null,
    }],
};

beforeEach(() => {
    mockGetCouncilMeeting.mockResolvedValue({ id: 'm1', cityId: 'rouen', name: 'Conseil municipal', dateTime: new Date('2026-04-27T16:00:00Z') });
    mockGetCity.mockResolvedValue({ id: 'rouen', name_municipality: 'Ville de Rouen', timezone: 'Europe/Paris', realm: 'france', language: 'fr' });
    mockGetPeopleOfCityForContent.mockResolvedValue([chair]);
    mockGetTranscript.mockResolvedValue([{
        id: 's1', startTimestamp: 5,
        speakerTag: { personId: 'p1', label: 'SPEAKER_00' },
        utterances: [{ text: 'La séance est ouverte.' }],
    }]);
});

describe('generateMeetingDocxBuffer', () => {
    it('titles the speakers in the city language, the language the municipality reads', async () => {
        const buffer = await generateMeetingDocxBuffer('rouen', 'm1');
        const xml = await docxPart(buffer);

        expect(xml).toContain('>Président(e) </w:t>');
    });

    it('throws NotFoundError for a meeting with no transcript yet', async () => {
        mockGetTranscript.mockResolvedValue([]);

        await expect(generateMeetingDocxBuffer('rouen', 'm1')).rejects.toBeInstanceOf(NotFoundError);
    });
});

// #1131: the anchors are for the preview of a superadmin. The export and the email have no way to ask for them.
describe('the minutes DOCX', () => {
    it('marks the start of each block only in the file of the preview', async () => {
        const plain = await docxPart(await generateMinutesDocxBuffer(councilWithAbsentPresident()));
        const { buffer } = await generateMinutesDocxWithAnchors(councilWithAbsentPresident());

        expect(plain).not.toContain('w:name="_block_');
        expect(await docxPart(buffer)).toContain('w:name="_block_0"');
    });

    it('gives the types of the blocks with the file of the preview, from one read of the template', async () => {
        const reads = jest.mocked(prisma.documentSendSetting.findFirst);
        reads.mockClear();

        const { blockTypes } = await generateMinutesDocxWithAnchors(councilWithAbsentPresident());

        expect(blockTypes).toEqual(MINUTES_TEMPLATE.blocks.map(({ type }) => type));
        expect(reads).toHaveBeenCalledTimes(1);
    });
});
