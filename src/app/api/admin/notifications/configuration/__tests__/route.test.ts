/** @jest-environment node */
import type { NextRequest } from 'next/server';

/**
 * The notification setting of bodies in any city is for a superadmin only
 * (#1032). These tests run the real guard of `@/lib/auth` and the real write
 * of `@/lib/db/administrativeBodies` against a stubbed session and database.
 */
const mockAuth = jest.fn();
jest.mock('@/auth', () => ({ auth: () => mockAuth() }));

const mockModels = {
    user: { findUnique: jest.fn() },
    city: { findUnique: jest.fn() },
    administrativeBody: { findMany: jest.fn(), updateMany: jest.fn() },
};
const mockPrisma = {
    ...mockModels,
    // The write runs in a transaction. The stub runs it on the same models.
    $transaction: jest.fn(async (run: (tx: typeof mockModels) => unknown) => run(mockModels)),
};
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/lib/cache/afterResponse', () => ({ revalidateAfterResponse: jest.fn() }));

import { PATCH } from '@/app/api/admin/notifications/configuration/route';
import { ForbiddenError } from '@/lib/api/errors';
import { revalidateAfterResponse } from '@/lib/cache/afterResponse';
import { setNotificationBehavior } from '@/lib/db/administrativeBodies';
import { bodyGrant, cityGrant, grant, realmGrant } from '@/lib/auth/__tests__/fixtures';

type Administers = ReturnType<typeof grant>;

const request = (body: unknown) => new Request('http://localhost/api/admin/notifications/configuration', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}) as unknown as NextRequest;

const DISABLE = { bodyIds: ['council', 'committee'], notificationBehavior: 'NOTIFICATIONS_DISABLED' };

const requestWithText = (text: string) => new Request('http://localhost/api/admin/notifications/configuration', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: text,
}) as unknown as NextRequest;

function signInAs(isSuperAdmin: boolean, administers: Administers[]) {
    mockAuth.mockResolvedValue({ user: { email: 'admin@example.com' } });
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'admin@example.com', isSuperAdmin, administers });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.city.findUnique.mockResolvedValue({ realm: 'greece' });
    mockPrisma.administrativeBody.findMany.mockResolvedValue([{ cityId: 'athens' }, { cityId: 'athens' }]);
    mockPrisma.administrativeBody.updateMany.mockResolvedValue({ count: 2 });
});

describe.each<[string, Administers[]]>([
    ['an admin of the realm', [realmGrant('greece')]],
    ['an admin of the city of the bodies', [cityGrant('athens')]],
    ['an admin of one of the bodies', [bodyGrant('council', 'athens')]],
    ['a user with no grant', []],
])('%s', (_label, administers) => {
    beforeEach(() => signInAs(false, administers));

    it('gets 403, and no body changes', async () => {
        const response = await PATCH(request(DISABLE));

        expect(response.status).toBe(403);
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });

    it('gets 403 for a request that is not valid also, so the parse tells nothing', async () => {
        const response = await PATCH(request({ bodyIds: [] }));

        expect(response.status).toBe(403);
    });

    it('is refused by the write itself, which does not rely on the guard of the route', async () => {
        await expect(setNotificationBehavior(['council', 'committee'], 'NOTIFICATIONS_DISABLED')).rejects.toBeInstanceOf(ForbiddenError);

        expect(mockPrisma.administrativeBody.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });
});

describe('a person who is not signed in', () => {
    beforeEach(() => mockAuth.mockResolvedValue(null));

    it('is refused, and no body changes', async () => {
        const response = await PATCH(request(DISABLE));

        expect(response.status).toBe(401);
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });
});

describe('a superadmin', () => {
    beforeEach(() => signInAs(true, []));

    it('sets the setting of every named body in one write', async () => {
        const response = await PATCH(request(DISABLE));

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ updated: 2 });
        expect(mockPrisma.administrativeBody.updateMany).toHaveBeenCalledWith({
            where: { id: { in: ['council', 'committee'] } },
            data: { notificationBehavior: 'NOTIFICATIONS_DISABLED' },
        });
    });

    it('clears the cached body list of each city once', async () => {
        mockPrisma.administrativeBody.findMany.mockResolvedValue([{ cityId: 'athens' }, { cityId: 'athens' }, { cityId: 'chania' }]);
        mockPrisma.administrativeBody.updateMany.mockResolvedValue({ count: 3 });

        await PATCH(request({ bodyIds: ['a', 'b', 'c'], notificationBehavior: 'NOTIFICATIONS_AUTO' }));

        expect(revalidateAfterResponse).toHaveBeenCalledWith({
            tags: ['city:athens:administrativeBodies', 'city:chania:administrativeBodies'],
        });
    });

    it('counts a body once when the request names it two times', async () => {
        mockPrisma.administrativeBody.findMany.mockResolvedValue([{ cityId: 'athens' }]);
        mockPrisma.administrativeBody.updateMany.mockResolvedValue({ count: 1 });

        const response = await PATCH(request({ bodyIds: ['council', 'council'], notificationBehavior: 'NOTIFICATIONS_AUTO' }));

        expect(response.status).toBe(200);
        expect(mockPrisma.administrativeBody.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: { in: ['council'] } } }),
        );
    });

    it('gets 404 for an unknown body, and no body changes', async () => {
        mockPrisma.administrativeBody.findMany.mockResolvedValue([{ cityId: 'athens' }]);

        const response = await PATCH(request(DISABLE));

        expect(response.status).toBe(404);
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });

    it('gets 404 when a body goes away between the read and the write, and clears no cache', async () => {
        mockPrisma.administrativeBody.updateMany.mockResolvedValue({ count: 1 });

        const response = await PATCH(request(DISABLE));

        expect(response.status).toBe(404);
        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
    });

    it('gets 400 for more bodies than one request takes, and no body changes', async () => {
        const bodyIds = Array.from({ length: 2001 }, (_, index) => `body-${index}`);

        const response = await PATCH(request({ bodyIds, notificationBehavior: 'NOTIFICATIONS_AUTO' }));

        expect(response.status).toBe(400);
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });

    it('gets 400 for a body that is not JSON', async () => {
        const response = await PATCH(requestWithText('{"bodyIds": ['));

        expect(response.status).toBe(400);
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', { bodyIds: [], notificationBehavior: 'NOTIFICATIONS_AUTO' }],
        ['an unknown setting', { bodyIds: ['council'], notificationBehavior: 'NOTIFICATIONS_SOMETIMES' }],
        ['no setting', { bodyIds: ['council'] }],
    ])('gets 400 for %s, and no body changes', async (_label, body) => {
        const response = await PATCH(request(body));

        expect(response.status).toBe(400);
        expect(mockPrisma.administrativeBody.updateMany).not.toHaveBeenCalled();
    });
});
