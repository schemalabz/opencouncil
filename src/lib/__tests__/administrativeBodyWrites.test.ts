/** @jest-environment node */
jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: jest.fn((callback: () => unknown) => { callback(); }) }));
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), revalidateTag: jest.fn() }));
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: jest.fn() }));
jest.mock('@/lib/db/meetings', () => ({ upcomingMeetingsTag: (realm: string) => `realm:${realm}:upcoming-meetings` }));
jest.mock('@/lib/db/subject', () => ({ landingSubjectsTag: (realm: string) => `realm:${realm}:landing-subjects` }));

import { revalidatePath, revalidateTag } from 'next/cache';
import { revalidateAfterBodyWrite } from '@/lib/administrativeBodyWrites';
import { getCityRealm } from '@/lib/db/cityRealm';

const mockGetCityRealm = jest.mocked(getCityRealm);
const tags = () => jest.mocked(revalidateTag).mock.calls.map(([tag]) => tag);
const paths = () => jest.mocked(revalidatePath).mock.calls.map(([path, type]) => [path, type]);

const PRIMARY = { cityId: 'zografou', type: 'council', tier: 'primary' } as const;
const SECONDARY = { cityId: 'zografou', type: 'council', tier: 'secondary' } as const;

beforeEach(() => jest.clearAllMocks());

describe('revalidateAfterBodyWrite', () => {
    it('refreshes the city and its realm after a tier change', async () => {
        mockGetCityRealm.mockResolvedValue('greece');

        await revalidateAfterBodyWrite(PRIMARY, SECONDARY);

        expect(mockGetCityRealm).toHaveBeenCalledWith('zografou');
        expect(tags()).toEqual([
            'city:zografou:administrativeBodies',
            'city:zografou:meetings',
            'city:zografou:people',
            'city:zografou:basic',
            'cities:all',
            'realm:greece:cities:all',
            'realm:greece:landing-subjects',
            'realm:greece:upcoming-meetings',
        ]);
        expect(paths()).toEqual([['/zografou/people', undefined], ['/zografou', 'layout']]);
    });

    it('refreshes the city of a tier change when the realm read fails, and rejects', async () => {
        mockGetCityRealm.mockRejectedValue(new Error('connection lost'));

        await expect(revalidateAfterBodyWrite(PRIMARY, SECONDARY)).rejects.toThrow('connection lost');

        expect(tags()).toEqual([
            'city:zografou:administrativeBodies',
            'city:zografou:meetings',
            'city:zografou:people',
            'city:zografou:basic',
        ]);
        expect(paths()).toEqual([['/zografou/people', undefined], ['/zografou', 'layout']]);
    });

    it('refreshes the bodies of the city of a new secondary body when the realm read fails, and rejects', async () => {
        mockGetCityRealm.mockRejectedValue(new Error('connection lost'));

        await expect(revalidateAfterBodyWrite(null, SECONDARY)).rejects.toThrow('connection lost');

        expect(tags()).toEqual(['city:zografou:administrativeBodies']);
        expect(paths()).toEqual([['/zografou/people', undefined]]);
    });

    it('reads no realm for a new primary body or an edit that keeps the tier and the type', async () => {
        await revalidateAfterBodyWrite(null, PRIMARY);
        await revalidateAfterBodyWrite(SECONDARY, SECONDARY);

        expect(mockGetCityRealm).not.toHaveBeenCalled();
        expect(tags()).toEqual(['city:zografou:administrativeBodies', 'city:zografou:administrativeBodies']);
    });
});
