/** @jest-environment node */
const mockFindMany = jest.fn();
jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: {
        user: { findMany: (...a: unknown[]) => mockFindMany(...a) },
    },
}));
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: jest.fn(async () => true),
    getCurrentUser: jest.fn(),
}));
jest.mock('@/lib/db/personClaim', () => ({ claimedLink: {} }));
jest.mock('@/lib/db/machineAccounts', () => ({ findMachineAccount: jest.fn() }));

import { getUsers } from '../users';

const getUsersFiltered = (filters: Parameters<typeof getUsers>[0]) => getUsers(filters);

beforeEach(() => {
    jest.clearAllMocks();
    mockFindMany.mockResolvedValue([]);
});

describe('getUsers city filters', () => {
    it('filters by petition city, people only', async () => {
        await getUsersFiltered({ petitionCityId: 'athens' });

        expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { isMachine: false, petitions: { some: { cityId: 'athens' } } },
        }));
    });

    it('lists people only when no city filter is given', async () => {
        await getUsersFiltered({});

        expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { isMachine: false },
        }));
    });
});
