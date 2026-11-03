/** @jest-environment node */
import type { NextRequest } from 'next/server';

jest.mock('@/lib/auth', () => ({ withRight: jest.fn() }));
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: jest.fn().mockResolvedValue('greece') }));
jest.mock('@/lib/db/notifications', () => ({
    createNotificationsForMeeting: jest.fn().mockResolvedValue({ notificationsCreated: 0, subjectsTotal: 2, notificationIds: [] }),
    previewNotificationImpact: jest.fn().mockResolvedValue({ totalUsers: 0, subjectImpact: {} }),
    requireManualNotificationsAllowed: jest.fn(),
}));
jest.mock('@/lib/notifications/deliver', () => ({ releaseNotifications: jest.fn() }));
jest.mock('@/lib/discord', () => ({ sendNotificationsCreatedAdminAlert: jest.fn(), sendNotificationsSentAdminAlert: jest.fn() }));
// The Discord alert reads the meeting.
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: { councilMeeting: { findUnique: jest.fn().mockResolvedValue({ administrativeBody: null }) } } }));

import { POST } from '@/app/api/cities/[cityId]/meetings/[meetingId]/notifications/route';
import { POST as PREVIEW } from '@/app/api/cities/[cityId]/meetings/[meetingId]/notifications/preview/route';
import { withRight } from '@/lib/auth';
import { createNotificationsForMeeting, previewNotificationImpact } from '@/lib/db/notifications';
import { ForbiddenError, UnauthorizedError, validationErrorSchema } from '@/lib/api/errors';

const params = { params: Promise.resolve({ cityId: 'athens', meetingId: 'm1' }) };
const request = (body: unknown) => new Request('http://localhost/api/cities/athens/meetings/m1/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}) as unknown as NextRequest;

beforeEach(() => {
    jest.clearAllMocks();
    (withRight as jest.Mock).mockResolvedValue(undefined);
});

describe('POST /api/cities/[cityId]/meetings/[meetingId]/notifications', () => {
    it('creates the notifications with the importance of each subject, and the defaults for a missing one', async () => {
        const response = await POST(request({
            type: 'beforeMeeting',
            subjectImportances: { s1: { topicImportance: 'high', proximityImportance: 'near' }, s2: {} },
        }), params);

        expect(response.status).toBe(200);
        expect(createNotificationsForMeeting).toHaveBeenCalledWith('athens', 'm1', 'beforeMeeting', {
            s1: { topicImportance: 'high', proximityImportance: 'near' },
            s2: { topicImportance: 'doNotNotify', proximityImportance: 'none' },
        });
        expect(withRight).toHaveBeenCalledTimes(1);
        expect(withRight).toHaveBeenCalledWith('notification.send', { cityId: 'athens', councilMeetingId: 'm1' });
    });

    it('asks for admin on the realm of the city to send at once, and creates nothing without it', async () => {
        (withRight as jest.Mock)
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new ForbiddenError('Not authorized'));

        const response = await POST(request({ type: 'afterMeeting', subjectImportances: {}, sendImmediately: true }), params);

        expect(response.status).toBe(403);
        expect(withRight).toHaveBeenLastCalledWith('admin', { realm: 'greece' });
        expect(createNotificationsForMeeting).not.toHaveBeenCalled();
    });

    it.each([
        [{ type: 'duringMeeting' }, ['type']],
        [{ type: 'afterMeeting', subjectImportances: { s1: null } }, ['subjectImportances', 's1']],
        [{ type: 'afterMeeting', subjectImportances: { s1: { topicImportance: 'urgent' } } }, ['subjectImportances', 's1', 'topicImportance']],
        [{ type: 'afterMeeting', sendImmediately: 'yes' }, ['sendImmediately']],
    ])('answers %j with a 400 ValidationError and creates nothing', async (body, path) => {
        const response = await POST(request(body), params);

        expect(response.status).toBe(400);
        const json = await response.json();
        expect(validationErrorSchema.safeParse(json).success).toBe(true);
        expect(json.error.map((issue: { path: unknown[] }) => issue.path)).toEqual([path]);
        expect(createNotificationsForMeeting).not.toHaveBeenCalled();
    });
});

describe('POST /api/cities/[cityId]/meetings/[meetingId]/notifications/preview', () => {
    it('previews the impact of the importance of each subject', async () => {
        const response = await PREVIEW(request({ subjectImportances: { s1: { topicImportance: 'normal' } } }), params);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ totalUsers: 0, subjectImpact: {} });
        expect(previewNotificationImpact).toHaveBeenCalledWith('athens', 'm1', { s1: { topicImportance: 'normal', proximityImportance: 'none' } });
    });

    it('answers 401 JSON without a session, from the guard of the right', async () => {
        (withRight as jest.Mock).mockRejectedValue(new UnauthorizedError());

        const response = await PREVIEW(request({}), params);

        expect(withRight).toHaveBeenCalledWith('notification.send', { cityId: 'athens', councilMeetingId: 'm1' });
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'Authentication required' });
        expect(previewNotificationImpact).not.toHaveBeenCalled();
    });

    it('answers 403 JSON when the read refuses the user', async () => {
        (previewNotificationImpact as jest.Mock).mockRejectedValueOnce(new ForbiddenError());

        const response = await PREVIEW(request({}), params);

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: 'Not authorized' });
    });

    it('answers a malformed importance with a 400 ValidationError', async () => {
        const response = await PREVIEW(request({ subjectImportances: { s1: { proximityImportance: 'far' } } }), params);

        expect(response.status).toBe(400);
        expect(previewNotificationImpact).not.toHaveBeenCalled();
    });
});
