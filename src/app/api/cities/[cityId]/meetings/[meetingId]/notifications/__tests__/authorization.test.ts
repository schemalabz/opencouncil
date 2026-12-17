/** @jest-environment node */
import type { NextRequest } from 'next/server';

/**
 * The manual notifications of a meeting, and the preview of their audience,
 * are for a holder of `notification.send` on the meeting. A send without the
 * approval queue (`sendImmediately`) is for an admin of the realm of the
 * city, because it skips the review of the realm's admins. These tests run
 * the real guard of `@/lib/auth` against a stubbed session.
 */
const mockAuth = jest.fn();
jest.mock('@/auth', () => ({ auth: () => mockAuth() }));

const mockPrisma = {
    user: { findUnique: jest.fn() },
    city: { findUnique: jest.fn() },
    councilMeeting: { findUnique: jest.fn() },
};
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: mockPrisma }));
// The preview runs the real read of `@/lib/db/notifications`, whose guard is under test.
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/lib/db/notifications', () => ({
    ...jest.requireActual('@/lib/db/notifications'),
    createNotificationsForMeeting: jest.fn().mockResolvedValue({ notificationsCreated: 0, subjectsTotal: 0, notificationIds: [] }),
}));
jest.mock('@/lib/notifications/deliver', () => ({ releaseNotifications: jest.fn() }));
jest.mock('@/lib/discord', () => ({ sendNotificationsCreatedAdminAlert: jest.fn(), sendNotificationsSentAdminAlert: jest.fn() }));

import { POST } from '@/app/api/cities/[cityId]/meetings/[meetingId]/notifications/route';
import { POST as PREVIEW } from '@/app/api/cities/[cityId]/meetings/[meetingId]/notifications/preview/route';
import { createNotificationsForMeeting } from '@/lib/db/notifications';
import { bodyGrant, cityGrant, grant, realmGrant } from '@/lib/auth/__tests__/fixtures';

const CITY = 'athens';
const MEETING = 'm1';
const BODY = 'youth';
const params = { params: Promise.resolve({ cityId: CITY, meetingId: MEETING }) };
const request = (body: unknown) => new Request(`http://localhost/api/cities/${CITY}/meetings/${MEETING}/notifications`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}) as unknown as NextRequest;
const SEND_NOW = { type: 'beforeMeeting', subjectImportances: {}, sendImmediately: true };
const QUEUE = { type: 'beforeMeeting', subjectImportances: {} };

type Administers = ReturnType<typeof grant>;

function signInAs(isSuperAdmin: boolean, administers: Administers[] = []) {
    mockAuth.mockResolvedValue({ user: { email: 'admin@example.com' } });
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'admin@example.com', isSuperAdmin, administers });
}

// One row serves the scope of the guard (the body of the meeting) and the
// checks of the send (the notification setting of that body).
const meetingOf = (notificationBehavior: string | null) =>
    ({ administrativeBodyId: BODY, administrativeBody: notificationBehavior ? { notificationBehavior } : null });

beforeEach(() => {
    jest.clearAllMocks();
    // The realm of the city, for the realm admin's check.
    mockPrisma.city.findUnique.mockResolvedValue({ realm: 'greece' });
    mockPrisma.councilMeeting.findUnique.mockResolvedValue(meetingOf(null));
});

describe.each<[string, Administers]>([
    ['a viewer of the city', cityGrant(CITY, 'viewer')],
    ['a records keeper of the city', cityGrant(CITY, 'records')],
    ['an admin of another body of the city', bodyGrant('other-body', CITY)],
])('%s', (_label, held) => {
    beforeEach(() => signInAs(false, [held]));

    it('gets 403 from the manual notifications, and creates nothing', async () => {
        const response = await POST(request(QUEUE), params);

        expect(response.status).toBe(403);
        expect(createNotificationsForMeeting).not.toHaveBeenCalled();
    });

    it('gets 403 from the preview of the audience', async () => {
        const response = await PREVIEW(request({ subjectImportances: {} }), params);

        expect(response.status).toBe(403);
    });

    it('gets 403, and not the issues of the schema, from a malformed preview request', async () => {
        const response = await PREVIEW(request({ subjectImportances: 'all' }), params);

        expect(response.status).toBe(403);
    });
});

describe.each<[string, Administers]>([
    ['an admin of the city', cityGrant(CITY)],
    ['an admin of the body of the meeting', bodyGrant(BODY, CITY)],
    ['a holder of the highlights role on the city', cityGrant(CITY, 'highlights')],
])('%s', (_label, held) => {
    beforeEach(() => signInAs(false, [held]));

    it('creates the notifications of the meeting for the approval queue', async () => {
        const response = await POST(request(QUEUE), params);

        expect(response.status).toBe(200);
        expect(createNotificationsForMeeting).toHaveBeenCalledWith(CITY, MEETING, 'beforeMeeting', {});
    });

    it('gets 403 from a send without the approval queue, and creates nothing', async () => {
        const response = await POST(request(SEND_NOW), params);

        expect(response.status).toBe(403);
        expect(createNotificationsForMeeting).not.toHaveBeenCalled();
    });

    // A 409 comes from the checks of the send, so the guard of the preview passed.
    it('passes the guard of the preview of the audience', async () => {
        mockPrisma.councilMeeting.findUnique.mockResolvedValue(meetingOf('NOTIFICATIONS_DISABLED'));

        expect((await PREVIEW(request({ subjectImportances: {} }), params)).status).toBe(409);
    });
});

describe.each<[string, boolean, Administers[]]>([
    ['an admin of the realm of the city', false, [realmGrant('greece')]],
    ['a superadmin', true, []],
])('%s', (_label, isSuperAdmin, held) => {
    beforeEach(() => signInAs(isSuperAdmin, held));

    it('creates and sends the notifications of the meeting without the approval queue', async () => {
        const response = await POST(request(SEND_NOW), params);

        expect(response.status).toBe(200);
        expect(createNotificationsForMeeting).toHaveBeenCalledWith(CITY, MEETING, 'beforeMeeting', {});
    });

    // The send and the preview run the same checks (requireManualNotificationsAllowed).
    it('gets 409 from the send and from the preview for a body with its notifications off, after the guard', async () => {
        mockPrisma.councilMeeting.findUnique.mockResolvedValue(meetingOf('NOTIFICATIONS_DISABLED'));

        expect((await POST(request(SEND_NOW), params)).status).toBe(409);
        expect((await PREVIEW(request({ subjectImportances: {} }), params)).status).toBe(409);
        expect(createNotificationsForMeeting).not.toHaveBeenCalled();
    });
});

it('answers a superadmin 404 from the send and from the preview for a meeting that does not exist', async () => {
    signInAs(true);
    mockPrisma.councilMeeting.findUnique.mockResolvedValue(null);

    expect((await POST(request(SEND_NOW), params)).status).toBe(404);
    expect((await PREVIEW(request({ subjectImportances: {} }), params)).status).toBe(404);
});

it('refuses an admin of another realm a send without the approval queue', async () => {
    signInAs(false, [realmGrant('sweden')]);

    expect((await POST(request(SEND_NOW), params)).status).toBe(403);
    expect(createNotificationsForMeeting).not.toHaveBeenCalled();
});
