/** @jest-environment node */

const mockFindMany = jest.fn();

jest.mock('../prisma', () => ({
    __esModule: true,
    default: { person: { findMany: (...args: unknown[]) => mockFindMany(...args) } },
}));
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn() }));
jest.mock('@/lib/db/personImage', () => ({ rolesWithBodyType: jest.fn(), withPersonImageAuthorized: jest.fn(), withPersonImageKept: jest.fn() }));

import { getPeopleWithVoicePrintsForCity } from '../people';

it('asks for the columns of a voiceprint that the people page shows', async () => {
    mockFindMany.mockResolvedValue([]);
    await getPeopleWithVoicePrintsForCity('chania');
    const { select } = mockFindMany.mock.calls[0][0].include.voicePrints;
    expect(Object.keys(select).sort()).toEqual(['createdAt', 'endTimestamp', 'id', 'sourceAudioUrl', 'startTimestamp']);
});
