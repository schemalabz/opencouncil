/** @jest-environment node */
// The session-gated writers of cities.ts wrap every failure as a plain 500,
// except a refusal of the API: the form shows a 409 and a 404 to the editor.
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
jest.mock('../prisma', () => ({ __esModule: true, default: {} }));
jest.mock('../../cache', () => ({ createCache: jest.fn() }));
jest.mock('../../realm.server', () => ({ getRealm: jest.fn() }));
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn(), getCurrentUser: jest.fn(), getAdminRealms: jest.fn() }));
jest.mock('../citiesAdmin', () => ({
    CITY_COUNT_SELECT: {}, CITY_ORDER_BY: [],
    createCityDirect: jest.fn(), updateCityGeometryDirect: jest.fn(), getCityWithCountsDirect: jest.fn(),
}));

import { createCity } from '../cities';
import { createCityDirect } from '../citiesAdmin';
import { getAdminRealms } from '@/lib/auth';
import { ConflictError, ForbiddenError } from '@/lib/api/errors';

const refusal = new ConflictError('Cannot publish "trikala" as a demo: realm greece already has a supported city (Athens).');

beforeEach(() => {
    jest.clearAllMocks();
    // null is a superadmin: every realm.
    jest.mocked(getAdminRealms).mockResolvedValue(null);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('createCity', () => {
    const data = { id: 'trikala', realm: 'greece', status: 'demo' } as Parameters<typeof createCity>[0];

    it('passes the refusal of the demo rule through as it is', async () => {
        jest.mocked(createCityDirect).mockRejectedValueOnce(refusal);
        await expect(createCity(data)).rejects.toBe(refusal);
        expect(getAdminRealms).toHaveBeenCalled();
    });

    it('lets an admin of the realm create a city in it', async () => {
        jest.mocked(getAdminRealms).mockResolvedValue(['greece']);
        jest.mocked(createCityDirect).mockResolvedValueOnce(data as Awaited<ReturnType<typeof createCityDirect>>);
        await expect(createCity(data)).resolves.toBe(data);
    });

    it('refuses an admin of another realm, and writes nothing', async () => {
        jest.mocked(getAdminRealms).mockResolvedValue(['sweden']);
        await expect(createCity(data)).rejects.toBeInstanceOf(ForbiddenError);
        expect(createCityDirect).not.toHaveBeenCalled();
    });

    it('still hides any other failure behind the generic message', async () => {
        jest.mocked(createCityDirect).mockRejectedValueOnce(new Error('connection lost'));
        await expect(createCity(data)).rejects.toThrow('Failed to create city');
    });
});
