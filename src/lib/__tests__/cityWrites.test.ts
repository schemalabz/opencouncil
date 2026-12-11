/** @jest-environment node */
jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: jest.fn((callback: () => unknown) => { callback(); }) }));
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), revalidateTag: jest.fn() }));
jest.mock('@/lib/db/meetings', () => ({ upcomingMeetingsTag: (realm: string) => `realm:${realm}:upcoming-meetings` }));
jest.mock('@/lib/db/subject', () => ({ landingSubjectsTag: (realm: string) => `realm:${realm}:landing-subjects` }));

import { revalidatePath, revalidateTag } from 'next/cache';
import { revalidateAfterCityWrite } from '@/lib/cityWrites';

const CITY_TAGS = [
    'city:chania',
    'cities:all',
    'realm:greece:cities:all',
    'realm:greece:landing-subjects',
    'realm:greece:upcoming-meetings',
];

beforeEach(() => jest.clearAllMocks());

describe('revalidateAfterCityWrite', () => {
    it('refreshes the city, the city lists, the landing subjects and the upcoming meetings of its realm', () => {
        revalidateAfterCityWrite({ id: 'chania', realm: 'greece' }, { discoveryChanged: false, blocking: false });

        expect(jest.mocked(revalidateTag).mock.calls).toEqual(CITY_TAGS.map(tag => [tag, 'max']));
        expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('also refreshes the location map of the cities after a change of boundary, status or realm', () => {
        revalidateAfterCityWrite({ id: 'chania', realm: 'greece' }, { discoveryChanged: true, blocking: false });

        expect(jest.mocked(revalidateTag).mock.calls).toEqual(['city', ...CITY_TAGS].map(tag => [tag, 'max']));
    });

    it('expires the same tags at once for a blocking refresh', () => {
        revalidateAfterCityWrite({ id: 'chania', realm: 'greece' }, { discoveryChanged: true, blocking: true });

        expect(jest.mocked(revalidateTag).mock.calls).toEqual(['city', ...CITY_TAGS].map(tag => [tag, { expire: 0 }]));
    });
});
