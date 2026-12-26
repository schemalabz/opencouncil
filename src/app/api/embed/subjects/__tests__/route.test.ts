import { NextRequest } from 'next/server';
import { GET } from '../route';

jest.mock('@/lib/cache', () => ({
    getCityCached: jest.fn(async () => ({ id: 'zografou', realm: 'greece' })),
    getCityIdForGeohashCached: jest.fn(),
}));
jest.mock('@/lib/utils/realmBaseUrl', () => ({ realmBaseUrl: () => 'https://opencouncil.gr' }));
jest.mock('@/lib/hotSubjects', () => ({
    getRecentHotSubjects: jest.fn(async () => [
        { subject: { id: 's1', name: 'Θέμα', topic: null }, meeting: { id: 'm1', cityId: 'zografou', dateTime: new Date(0) } },
    ]),
    getHotSubjectsNearGeohash: jest.fn(),
    withDistances: jest.fn(),
}));

async function subjectUrl(query: string): Promise<string> {
    const res = await GET(new NextRequest(`https://opencouncil.gr/api/embed/subjects?cityId=zografou${query}`));
    return (await res.json()).subjects[0].url;
}

const taggedUrl = (source: string) =>
    `https://opencouncil.gr/zografou/m1/subjects/s1?utm_source=${source}&utm_medium=embed&utm_campaign=api&utm_content=zografou`;

describe('GET /api/embed/subjects', () => {
    it.each([
        ['names the site of a valid `ref` as the source', '&ref=osektutu', 'osektutu'],
        ['uses the default source without a `ref`', '', 'embed_api'],
        ['uses the default source for an invalid `ref`', '&ref=a%20b', 'embed_api'],
    ])('%s', async (_case, query, source) => {
        expect(await subjectUrl(query)).toBe(taggedUrl(source));
    });
});
