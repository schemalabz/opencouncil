/** @jest-environment node */

/**
 * The read of the Configuration tab of /admin/notifications (#1032). The
 * tests run the real guard, the real Notis client and the real count of
 * /admin/signups. Only the session, the database and the network are stubs.
 */
const mockAuth = jest.fn();
jest.mock('@/auth', () => ({ auth: () => mockAuth() }));

const mockPrisma = {
    user: { findUnique: jest.fn() },
    city: { findMany: jest.fn() },
};
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: mockPrisma }));

const mockEnv: { NOTIS_API_URL?: string; NOTIS_SERVICE_TOKEN?: string } = {};
jest.mock('@/env.mjs', () => ({ env: mockEnv }));

import { getNotificationConfig } from '../notificationConfig';
import { rosterToSignupRow, summarizeSignups } from '@/lib/admin/signup-series';
import { ForbiddenError } from '@/lib/api/errors';
import { realmGrant } from '@/lib/auth/__tests__/fixtures';

const ORIGINAL_FETCH = global.fetch;

const CITIES = [
    { id: 'athens', name: 'Athens', status: 'supported', supportsNotifications: true, administrativeBodies: [], _count: { notificationPreferences: 4 } },
    { id: 'chania', name: 'Chania', status: 'supported', supportsNotifications: true, administrativeBodies: [], _count: { notificationPreferences: 0 } },
];

const ROSTER = [
    { userId: 'u1', cityIds: ['athens'], createdAt: '2026-11-02T10:00:00.000Z', endedAt: null },
    { userId: 'u2', cityIds: ['athens', 'chania'], createdAt: '2026-11-03T10:00:00.000Z', endedAt: null },
    { userId: 'u3', cityIds: ['chania'], createdAt: '2026-11-04T10:00:00.000Z', endedAt: '2026-12-01T10:00:00.000Z' },
];

function signInAs(isSuperAdmin: boolean) {
    mockAuth.mockResolvedValue({ user: { email: 'admin@example.com' } });
    mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1', email: 'admin@example.com', isSuperAdmin, administers: isSuperAdmin ? [] : [realmGrant('greece')],
    });
}

function notisAnswers(status: number, body: unknown) {
    global.fetch = jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })) as unknown as typeof fetch;
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockEnv.NOTIS_API_URL = 'https://notis.test';
    mockEnv.NOTIS_SERVICE_TOKEN = 'token-token-token-token-token-token';
    mockPrisma.city.findMany.mockResolvedValue(CITIES);
    signInAs(true);
});

afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
    jest.restoreAllMocks();
});

describe('getNotificationConfig', () => {
    it('gives each city the phone count of the Signups page', async () => {
        notisAnswers(200, { subscribers: ROSTER });

        const config = await getNotificationConfig();

        expect(config.cities).toEqual(CITIES);
        expect(config.phoneSubscribersByCity).toEqual({ athens: 2, chania: 1 });
        expect(config.phoneSubscribersByCity).toEqual(
            summarizeSignups(ROSTER.map(rosterToSignupRow), new Date()).subscribersByCity,
        );
    });

    it.each<[string, () => void]>([
        ['Notis is not configured', () => { delete mockEnv.NOTIS_API_URL; }],
        ['Notis does not answer', () => { global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch; }],
        ['Notis answers with an error', () => notisAnswers(500, {})],
        ['Notis refuses the token', () => notisAnswers(401, {})],
    ])('still returns the cities, with no phone counts, when %s', async (_label, arrange) => {
        arrange();

        const config = await getNotificationConfig();

        expect(config.cities).toEqual(CITIES);
        expect(config.phoneSubscribersByCity).toBeNull();
    });

    it('counts only the readers who have the email summary on', async () => {
        notisAnswers(200, { subscribers: [] });

        await getNotificationConfig();

        expect(mockPrisma.city.findMany).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({
                _count: { select: { notificationPreferences: { where: { notifyByEmail: true } } } },
            }),
        }));
    });

    it('refuses a realm admin, and reads nothing', async () => {
        signInAs(false);
        notisAnswers(200, { subscribers: ROSTER });

        await expect(getNotificationConfig()).rejects.toBeInstanceOf(ForbiddenError);
        expect(mockPrisma.city.findMany).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled();
    });
});
