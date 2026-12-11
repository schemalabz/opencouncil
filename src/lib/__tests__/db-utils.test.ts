// Mock all dependencies before importing the module under test
jest.mock('../db/prisma', () => ({
    __esModule: true,
    default: {
        person: { findMany: jest.fn() },
        speakerSegment: { findMany: jest.fn() },
        $transaction: jest.fn(),
    }
}));
jest.mock('../db/transcript', () => ({ getTranscript: jest.fn() }));
jest.mock('../db/people', () => ({ getPeopleWhoMaySpeak: jest.fn() }));
jest.mock('../db/parties', () => ({ getPartiesForCity: jest.fn() }));
jest.mock('../db/topics', () => ({
    getTopics: jest.fn(),
}));
jest.mock('../db/cities', () => ({ getCity: jest.fn() }));
jest.mock('../db/meetings', () => ({
    getCouncilMeetingDirect: jest.fn(),
    // Mocked so a test can assert it is never reached: it consults the session,
    // which does not exist on the task-server callback path.
    getCouncilMeeting: jest.fn(),
}));
jest.mock('@/lib/s3', () => ({
    bucketKeyOf: (url: string) => url.startsWith('https://bucket.test/') ? url.slice('https://bucket.test/'.length) : null,
    presignGet: jest.fn(async (key: string) => `https://bucket.test/${key}?signed`),
}));
jest.mock('@/lib/uploads', () => ({ isMeetingUpload: jest.fn() }));

import prisma from '../db/prisma';
import { getTranscript } from '../db/transcript';
import { getPeopleWhoMaySpeak } from '../db/people';
import { getPartiesForCity } from '../db/parties';
import { getTopics } from '../db/topics';
import { getCity } from '../db/cities';
import { getCouncilMeeting, getCouncilMeetingDirect } from '../db/meetings';
import { getFixFromMinutesRequestBody, getFixTranscriptRequestBody, getRequestOnTranscriptRequestBody } from '../db/utils';
import { presignGet } from '@/lib/s3';
import { isMeetingUpload } from '@/lib/uploads';
import { roleWithRelationsInclude } from '@/lib/db/types';
import { makeTranscriptSegment, makePersonWithRoles } from '../../../tests/helpers/builders';

// The real catalog of the locale the code asks for.
jest.mock('next-intl/server', () => ({
    getTranslations: (o: { locale: string; namespace: string }) =>
        jest.requireActual('../../../tests/helpers/catalog').getTranslationsFromCatalog(o),
}));

const mockGetTranscript = getTranscript as jest.MockedFunction<typeof getTranscript>;
const mockGetCouncilMeetingDirect = getCouncilMeetingDirect as jest.MockedFunction<typeof getCouncilMeetingDirect>;
const mockGetCouncilMeeting = getCouncilMeeting as jest.MockedFunction<typeof getCouncilMeeting>;
const mockGetPeopleWhoMaySpeak = getPeopleWhoMaySpeak as jest.MockedFunction<typeof getPeopleWhoMaySpeak>;
const mockGetPartiesForCity = getPartiesForCity as jest.MockedFunction<typeof getPartiesForCity>;
const mockGetActiveTopicsForTasks = getTopics as jest.MockedFunction<typeof getTopics>;
const mockGetCity = getCity as jest.MockedFunction<typeof getCity>;
const mockPrismaPersonFindMany = (prisma.person.findMany as jest.Mock);

const CITY_ID = 'city-1';
const MEETING_ID = 'meeting-1';
const ADMIN_BODY_ID = 'admin-body-1';
const MEETING_DATE = new Date('2024-06-15T10:00:00Z');

// City fixtures are checked against the real shape rather than cast to `any`:
// `realm` and `language` drive the request body, and a typo'd or omitted one
// would otherwise only surface as an undefined at runtime.
type MockedCity = NonNullable<Awaited<ReturnType<typeof getCity>>>;
const mockCity = (city: Partial<MockedCity>) => mockGetCity.mockResolvedValue(city as MockedCity);

function setupCommonMocks() {
    mockGetCouncilMeetingDirect.mockResolvedValue({
        id: MEETING_ID,
        cityId: CITY_ID,
        administrativeBodyId: ADMIN_BODY_ID,
        dateTime: MEETING_DATE,
        administrativeBody: { id: ADMIN_BODY_ID, name: 'City Council' },
    } as any);

    mockGetPartiesForCity.mockResolvedValue([
        { id: 'party-a', name: 'Party A', cityId: CITY_ID },
        { id: 'party-b', name: 'Party B', cityId: CITY_ID },
    ] as any);

    mockGetActiveTopicsForTasks.mockResolvedValue([
        { id: 'topic-1', name: 'Environment', description: '' },
    ] as any);

    mockCity({
        id: CITY_ID,
        name: 'Test City',
        language: 'el',
        realm: 'greece',
        authorityType: 'municipality',
    });
}

describe('getRequestOnTranscriptRequestBody', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        setupCommonMocks();
    });

    it('reads the meeting through the ungated getter, so a callback with no session still resolves a draft', async () => {
        mockGetTranscript.mockResolvedValue([]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);

        await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(mockGetCouncilMeetingDirect).toHaveBeenCalledWith(CITY_ID, MEETING_ID);
        // getCouncilMeeting returns null for an unreleased meeting when no
        // session can edit the city. The transcribe callback never has one, so
        // reaching for it fails every draft meeting with "not found".
        expect(mockGetCouncilMeeting).not.toHaveBeenCalled();
    });

    it('resolves identified speakers with correct name, party, role, and speakerId', async () => {
        const person = makePersonWithRoles({
            id: 'person-1', name: 'Maria K.',
            partyId: 'party-a', partyName: 'Party A', roleName: 'Council Member',
        });

        mockGetTranscript.mockResolvedValue([
            makeTranscriptSegment({ id: 'seg-1', personId: 'person-1', label: 'Maria (raw)' }),
        ] as any);
        mockPrismaPersonFindMany.mockResolvedValue([person]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([person]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.transcript[0].speakerName).toBe('Maria K.');
        expect(result.transcript[0].speakerParty).toBe('Party A');
        expect(result.transcript[0].speakerId).toBe('person-1');
        expect(result.topicLabels).toEqual([{ name: 'Environment', description: '' }]);
    });

    it('sends the party a speaker held on the meeting date, not the party they hold today', async () => {
        const person = makePersonWithRoles({ id: 'person-1', name: 'Maria K.', partyId: 'party-a', partyName: 'Party A' });
        // Party A until after the meeting, Party B since then.
        person.roles[0].endDate = new Date('2025-01-01T00:00:00Z');
        const later = makePersonWithRoles({ id: 'person-1', name: 'Maria K.', partyId: 'party-b', partyName: 'Party B' });
        person.roles.push({ ...later.roles[0], id: 'role-later', startDate: new Date('2025-01-01T00:00:00Z') });

        mockGetTranscript.mockResolvedValue([makeTranscriptSegment({ id: 'seg-1', personId: 'person-1' })] as any);
        mockPrismaPersonFindMany.mockResolvedValue([person]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([person]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.transcript[0].speakerParty).toBe('Party A');
    });

    it('titles a president without a stored name in the city language', async () => {
        mockCity({ id: CITY_ID, name: 'Rouen', language: 'fr', realm: 'france' });
        const chair = makePersonWithRoles({ id: 'person-1', name: 'Marie D.', partyId: 'party-a', partyName: 'Party A' });
        chair.roles.push({ ...chair.roles[0], id: 'chair', partyId: null, party: null,
            administrativeBodyId: ADMIN_BODY_ID, isHead: true, name: null, name_en: null });
        mockGetTranscript.mockResolvedValue([makeTranscriptSegment({ id: 'seg-1', personId: 'person-1' })] as any);
        mockPrismaPersonFindMany.mockResolvedValue([chair]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([chair]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.transcript[0].speakerRole).toBe('Président(e), Body');
    });

    it('sends the country of the city realm, so locations geocode in the right country', async () => {
        mockGetTranscript.mockResolvedValue([]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);
        mockCity({ id: CITY_ID, name: 'Novi Sad', language: 'sr', realm: 'serbia' });

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.country).toBe('RS');
        expect(result.cityLanguage).toBe('sr');
    });

    it('sends the kind of the authority, so the backend words its prompts for a region (#993)', async () => {
        mockGetTranscript.mockResolvedValue([]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);

        expect((await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID)).authorityType).toBe('municipality');

        mockCity({ id: CITY_ID, name: 'Θεσσαλία', language: 'el', realm: 'greece', authorityType: 'region' });
        expect((await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID)).authorityType).toBe('region');
    });

    it('resolves speakers NOT in the meeting people list but identified in transcript', async () => {
        // Bug fix scenario: speaker assigned in transcript review whose person
        // record is outside the meeting's administrative body filter.
        const outsidePerson = makePersonWithRoles({
            id: 'person-outside', name: 'Nikos P.',
            partyId: 'party-b', partyName: 'Party B',
            roleName: 'Committee Member', adminBodyId: 'other-admin-body',
        });

        mockGetTranscript.mockResolvedValue([
            makeTranscriptSegment({ id: 'seg-1', personId: 'person-outside', label: 'Nikos (typo)' }),
        ] as any);
        // Direct DB query finds the person
        mockPrismaPersonFindMany.mockResolvedValue([outsidePerson]);
        // The meeting's people do NOT include this person
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        // Should use identified person's real name, NOT the raw label
        expect(result.transcript[0].speakerName).toBe('Nikos P.');
        expect(result.transcript[0].speakerParty).toBe('Party B');
        expect(result.transcript[0].speakerId).toBe('person-outside');
    });

    it('falls back to speakerTag.label for unidentified speakers', async () => {
        mockGetTranscript.mockResolvedValue([
            makeTranscriptSegment({ id: 'seg-1', personId: null, label: 'Unknown Speaker 1' }),
        ] as any);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.transcript[0].speakerName).toBe('Unknown Speaker 1');
        expect(result.transcript[0].speakerParty).toBeNull();
        expect(result.transcript[0].speakerId).toBeNull();
        expect(result.transcript[0].speakerRole).toBeNull();
    });

    it('uses the meeting\'s people for people and partiesWithPeople, not identifiedPeople', async () => {
        const councilMember = makePersonWithRoles({
            id: 'person-1', name: 'Anna S.',
            partyId: 'party-a', partyName: 'Party A',
        });
        const outsideSpeaker = makePersonWithRoles({
            id: 'person-outside', name: 'Nikos P.',
            partyId: 'party-b', partyName: 'Party B',
            adminBodyId: 'other-admin-body',
        });

        mockGetTranscript.mockResolvedValue([
            makeTranscriptSegment({ id: 'seg-1', personId: 'person-1' }),
            makeTranscriptSegment({ id: 'seg-2', personId: 'person-outside' }),
        ] as any);
        mockPrismaPersonFindMany.mockResolvedValue([councilMember, outsideSpeaker]);
        // Only councilMember may speak at the meeting
        mockGetPeopleWhoMaySpeak.mockResolvedValue([councilMember]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        const partyA = result.partiesWithPeople.find(p => p.name === 'Party A');
        const partyB = result.partiesWithPeople.find(p => p.name === 'Party B');

        expect(partyA?.people).toHaveLength(1);
        expect(partyA?.people[0].name).toBe('Anna S.');
        // outsideSpeaker is NOT in meetingPeople, so Party B has no members
        expect(partyB?.people).toHaveLength(0);
        expect(result.people.map(p => p.id)).toEqual(['person-1']);
        // One selection for both: who may speak at this body's meeting, on its date.
        expect(mockGetPeopleWhoMaySpeak).toHaveBeenCalledTimes(1);
        expect(mockGetPeopleWhoMaySpeak).toHaveBeenCalledWith(CITY_ID, ADMIN_BODY_ID, MEETING_DATE);
    });

    it('lists in people those who have no party, whom partiesWithPeople leaves out', async () => {
        const member = makePersonWithRoles({ id: 'p-member', name: 'Anna S.', partyId: 'party-a', partyName: 'Party A' });
        const official = makePersonWithRoles({ id: 'p-official', name: 'General Secretary', partyId: 'party-a' });
        mockGetTranscript.mockResolvedValue([]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([
            member,
            { ...official, roles: official.roles.map(role => ({ ...role, partyId: null, party: null })) },
        ]);

        const result = await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.people.map(p => [p.name, p.party])).toEqual([['Anna S.', 'Party A'], ['General Secretary', null]]);
        expect(result.partiesWithPeople.flatMap(party => party.people.map(p => p.name))).toEqual(['Anna S.']);
    });

    it('skips prisma.person.findMany when no speakers have personId', async () => {
        mockGetTranscript.mockResolvedValue([
            makeTranscriptSegment({ id: 'seg-1', personId: null, label: 'Speaker 1' }),
            makeTranscriptSegment({ id: 'seg-2', personId: null, label: 'Speaker 2' }),
        ] as any);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);

        await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(mockPrismaPersonFindMany).not.toHaveBeenCalled();
    });

    it('deduplicates personIds before querying', async () => {
        const person = makePersonWithRoles({
            id: 'person-1', name: 'Maria K.',
            partyId: 'party-a', partyName: 'Party A',
        });

        mockGetTranscript.mockResolvedValue([
            makeTranscriptSegment({ id: 'seg-1', personId: 'person-1' }),
            makeTranscriptSegment({ id: 'seg-2', personId: 'person-1' }),
            makeTranscriptSegment({ id: 'seg-3', personId: 'person-1' }),
        ] as any);
        mockPrismaPersonFindMany.mockResolvedValue([person]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([person]);

        await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(mockPrismaPersonFindMany).toHaveBeenCalledWith({
            where: { id: { in: ['person-1'] } },
            include: { roles: roleWithRelationsInclude },
        });
    });
});

describe('getFixTranscriptRequestBody', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        setupCommonMocks();
        mockGetTranscript.mockResolvedValue([makeTranscriptSegment({ id: 'seg-1' })]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);
        mockPrismaPersonFindMany.mockResolvedValue([]);
    });

    it('sends the meeting\'s people, members and visitors, and each segment\'s speaker tag', async () => {
        // A role belongs to a party or to a body, never both (validateRoles), so the
        // shared builder's combined role is narrowed to a body role here.
        const withBodyRole = (id: string, name: string, adminBodyId: string) => {
            const person = makePersonWithRoles({ id, name, partyId: 'party-a', adminBodyId });
            return { ...person, roles: person.roles.map(role => ({ ...role, partyId: null, party: null })) };
        };
        mockGetPeopleWhoMaySpeak.mockResolvedValue([
            withBodyRole('p-visitor', 'Visiting Councillor', 'another-body'),
            withBodyRole('p-member', 'Body Member', ADMIN_BODY_ID),
        ]);

        const result = await getFixTranscriptRequestBody(MEETING_ID, CITY_ID);

        expect(result.people.map(p => [p.id, p.memberOfMeetingBody])).toEqual([['p-member', true], ['p-visitor', false]]);
        expect(result.transcript[0].speakerTagId).toBe('tag-seg-1');
        // One load of the meeting, shared with the plain transcript request.
        expect(mockGetCouncilMeetingDirect).toHaveBeenCalledTimes(1);
    });

    it('keeps speaker tags apart, which the plain transcript request does not', async () => {
        await getFixTranscriptRequestBody(MEETING_ID, CITY_ID);
        expect(mockGetTranscript).toHaveBeenLastCalledWith(MEETING_ID, CITY_ID, { joinAdjacentSameSpeakerSegments: true, joinSameSpeakerTagOnly: true });

        await getRequestOnTranscriptRequestBody(MEETING_ID, CITY_ID);
        expect(mockGetTranscript).toHaveBeenLastCalledWith(MEETING_ID, CITY_ID, { joinAdjacentSameSpeakerSegments: true, joinSameSpeakerTagOnly: false });
    });
});

describe('getFixFromMinutesRequestBody', () => {
    const OWN_KEY = 'uploads/city-1_meeting-1_municipalMinutes_0a1b2c3d.pdf';
    const withMinutes = (municipalMinutesUrl: string) => mockGetCouncilMeetingDirect.mockResolvedValue({
        id: MEETING_ID,
        cityId: CITY_ID,
        administrativeBodyId: ADMIN_BODY_ID,
        dateTime: MEETING_DATE,
        administrativeBody: { id: ADMIN_BODY_ID, name: 'City Council' },
        municipalMinutesUrl,
        sessionNumber: 12,
    } as NonNullable<Awaited<ReturnType<typeof getCouncilMeetingDirect>>>);

    beforeEach(() => {
        jest.clearAllMocks();
        setupCommonMocks();
        mockGetTranscript.mockResolvedValue([]);
        mockGetPeopleWhoMaySpeak.mockResolvedValue([]);
        mockCity({ id: CITY_ID, name: 'Test City', language: 'el', realm: 'greece', timezone: 'Europe/Athens' });
    });

    it('sends a signed URL of the minutes uploaded for the meeting, which stay private in the bucket', async () => {
        withMinutes(`https://bucket.test/${OWN_KEY}`);
        jest.mocked(isMeetingUpload).mockReturnValue(true);

        const result = await getFixFromMinutesRequestBody(MEETING_ID, CITY_ID);

        expect(isMeetingUpload).toHaveBeenCalledWith(OWN_KEY, expect.objectContaining({ id: MEETING_ID, cityId: CITY_ID, administrativeBodyId: ADMIN_BODY_ID }), 'municipalMinutes');
        expect(presignGet).toHaveBeenCalledWith(OWN_KEY, 24 * 60 * 60);
        expect(result.municipalMinutesUrl).toBe(`https://bucket.test/${OWN_KEY}?signed`);
        expect(result.meetingDate).toBe('2024-06-15');
        expect(result.sessionNumber).toBe(12);
    });

    it('refuses to sign a file of our bucket that was not uploaded for the meeting', async () => {
        withMinutes('https://bucket.test/uploads/city-1_meeting-2_municipalMinutes_0a1b2c3d.pdf');
        jest.mocked(isMeetingUpload).mockReturnValue(false);

        await expect(getFixFromMinutesRequestBody(MEETING_ID, CITY_ID)).rejects.toThrow(/not uploaded for this meeting/);
        expect(presignGet).not.toHaveBeenCalled();
    });

    it('sends a URL outside our bucket as it is', async () => {
        withMinutes('https://example.gov.gr/praktika.pdf');

        const result = await getFixFromMinutesRequestBody(MEETING_ID, CITY_ID);

        expect(result.municipalMinutesUrl).toBe('https://example.gov.gr/praktika.pdf');
        expect(presignGet).not.toHaveBeenCalled();
    });
});
