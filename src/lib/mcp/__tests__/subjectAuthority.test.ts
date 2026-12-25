/** @jest-environment node */
// A region is a city row. A subject of an MCP list says which kind of authority
// discussed it, and list_hot_subjects filters by kind with a list of city ids,
// as the search does (#994).
jest.mock('@/lib/search/core', () => ({ searchInRealm: jest.fn() }));
jest.mock('@/lib/db/subject', () => ({
    getHotSubjectsCached: jest.fn(),
    getSubject: jest.fn(),
    getDiscussionSecondsForSubjects: jest.fn(),
}));
jest.mock('@/lib/hotSubjects', () => ({ getHotSubjectsNearPoint: jest.fn(), withDistances: jest.fn() }));
jest.mock('@/lib/db/cities', () => ({ getCities: jest.fn(), getCity: jest.fn(), getListedCityAtPoint: jest.fn() }));
jest.mock('@/lib/db/cityAuthority', () => ({ getCityAuthoritiesInRealm: jest.fn() }));
jest.mock('@/lib/db/cityTimezone', () => ({ getCityTimezone: jest.fn() }));
jest.mock('@/lib/meetingName', () => ({
    ...jest.requireActual('@/lib/meetingName'),
    meetingLabel: () => 'label',
    meetingLabelInCity: () => 'label',
}));
jest.mock('../realmGuards', () => ({
    assertCitiesInRealm: jest.fn(),
    requireCityBodies: jest.fn(),
    requireRealmBodies: jest.fn(),
    requireRealmCity: jest.fn(),
}));
jest.mock('../realm-context', () => ({
    currentRealm: () => 'greece',
    currentBaseUrl: () => 'https://opencouncil.gr',
    cityBaseUrl: () => 'https://opencouncil.gr',
    rememberCityRealm: jest.fn(),
}));
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('next-intl/server', () => ({ getTranslations: jest.fn() }));

import { searchInRealm } from '@/lib/search/core';
import { getHotSubjectsCached } from '@/lib/db/subject';
import { getHotSubjectsNearPoint, withDistances } from '@/lib/hotSubjects';
import { getCities, getListedCityAtPoint } from '@/lib/db/cities';
import { getCityAuthoritiesInRealm } from '@/lib/db/cityAuthority';
import { getCityTimezone } from '@/lib/db/cityTimezone';
import { mcpListHotSubjects, mcpListNearbySubjects, mcpSearch } from '../data';

const hotMock = getHotSubjectsCached as jest.Mock;
const kindsMock = getCityAuthoritiesInRealm as jest.Mock;

const ATHENS = { id: 'athens', authorityType: 'municipality' };
const ATTICA = { id: 'attica', authorityType: 'region' };
const hotRow = (id: string, cityId: string) => ({
    id, name: id, description: '', cityId, cityName: cityId, councilMeetingId: 'm1',
    meetingDate: null, meetingName: null, bodyName: null, topicName: null,
});

beforeEach(() => {
    jest.clearAllMocks();
    hotMock.mockResolvedValue([]);
    // As the real function does: the cities of the ids, each with its kind.
    kindsMock.mockImplementation(async (ids: string[]) => [ATHENS, ATTICA].filter(city => ids.includes(city.id)));
    (getCities as jest.Mock).mockResolvedValue([ATHENS, ATTICA]);
    (getCityTimezone as jest.Mock).mockResolvedValue('Europe/Athens');
});

describe('list_hot_subjects', () => {
    it('gives each subject the kind of its authority', async () => {
        hotMock.mockResolvedValue([hotRow('s1', 'athens'), hotRow('s2', 'attica')]);

        const result = await mcpListHotSubjects({ daysBack: 7, limit: 10 });

        expect(result.subjects.map(subject => [subject.id, subject.authorityType])).toEqual([['s1', 'municipality'], ['s2', 'region']]);
        expect(hotMock.mock.calls[0][1]).toMatchObject({ cityIds: undefined });
        expect(result).not.toHaveProperty('note');
    });

    it('leaves out a row of the cache whose city is gone', async () => {
        hotMock.mockResolvedValue([hotRow('s1', 'athens'), hotRow('s3', 'deleted-city')]);

        const result = await mcpListHotSubjects({ daysBack: 7, limit: 10 });

        expect(result.subjects.map(subject => subject.id)).toEqual(['s1']);
    });

    it('turns the kind filter into the cities of that kind', async () => {
        hotMock.mockResolvedValue([hotRow('s2', 'attica')]);

        const result = await mcpListHotSubjects({ daysBack: 7, limit: 10, authorityTypes: ['region'] });

        expect(getCities).toHaveBeenCalledWith({}, 'greece');
        expect(hotMock.mock.calls[0][1]).toMatchObject({ cityIds: ['attica'] });
        expect(result.subjects).toHaveLength(1);
        expect(result).not.toHaveProperty('note');
    });

    it('keeps a city of cityIds only when its kind matches too', async () => {
        await mcpListHotSubjects({ daysBack: 7, limit: 10, cityIds: ['athens', 'attica'], authorityTypes: ['municipality'] });

        expect(getCities).not.toHaveBeenCalled();
        expect(hotMock.mock.calls[0][1]).toMatchObject({ cityIds: ['athens'] });
    });

    // An empty city list means "no city filter" to the ranking.
    it('ranks nothing, and says so, when no city is of the kind', async () => {
        const result = await mcpListHotSubjects({ daysBack: 7, limit: 10, cityIds: ['athens'], authorityTypes: ['region'] });

        expect(hotMock).not.toHaveBeenCalled();
        expect(result.subjects).toEqual([]);
        expect(result.note).toMatch(/authorityTypes filter is on and no subject matches/);
    });
});

describe('list_nearby_subjects and search', () => {
    it('give each subject the kind of its authority', async () => {
        (getListedCityAtPoint as jest.Mock).mockResolvedValue({ id: 'attica', name: 'Αττική', authorityType: 'region' });
        (getHotSubjectsNearPoint as jest.Mock).mockResolvedValue({ subjects: [], meetingsScanned: 1, oldestMeetingDate: null });
        (withDistances as jest.Mock).mockResolvedValue([{
            subject: { id: 's1', name: 's1', description: '', topic: null },
            meeting: { id: 'm1', cityId: 'attica', dateTime: new Date('2026-12-01T10:00:00Z'), administrativeBody: null },
            distanceMeters: null,
        }]);
        const nearby = await mcpListNearbySubjects({ lat: 38, lng: 23.7, radiusMeters: 1000, limit: 10 });
        expect(nearby.subjects[0]).toMatchObject({ id: 's1', authorityType: 'region' });

        (searchInRealm as jest.Mock).mockResolvedValue({
            total: 1, dropped: 0, derivedFilters: {},
            results: [{
                id: 's2', name: 's2', description: '', cityId: 'attica', councilMeetingId: 'm1', topic: null, score: 1,
                councilMeeting: {
                    dateTime: new Date('2026-12-01T10:00:00Z'), administrativeBody: null,
                    city: { name: 'Αττική', realm: 'greece', timezone: 'Europe/Athens', authorityType: 'region' },
                },
            }],
        });
        const found = await mcpSearch({ page: 1, pageSize: 10 }, null);
        expect(found.results[0]).toMatchObject({ id: 's2', authorityType: 'region' });
    });
});
