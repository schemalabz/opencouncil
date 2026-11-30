/** @jest-environment node */
jest.mock('@/lib/db/meetings', () => ({ getCouncilMeeting: jest.fn() }));
jest.mock('@/lib/db/transcript', () => ({ getTranscript: jest.fn() }));
jest.mock('@/lib/db/cities', () => ({ getCity: jest.fn() }));
jest.mock('@/lib/db/people', () => ({}));
jest.mock('@/lib/db/highlights', () => ({ getHighlightsForMeeting: jest.fn() }));
jest.mock('@/lib/db/sharing/publicContent', () => ({ meetingTranscriptIsPublic: jest.fn(), meetingNotificationsDisabled: jest.fn().mockResolvedValue(false) }));
jest.mock('@/lib/db/meetingLifecycle', () => ({ originalScheduledDate: jest.fn() }));
jest.mock('@/lib/db/subject', () => ({}));
jest.mock('@/lib/statistics', () => ({}));
jest.mock('@/lib/db/tasks', () => ({ getMeetingTaskStatus: jest.fn() }));
jest.mock('@/lib/cache', () => ({ createCache: (fn: () => Promise<unknown>) => fn }));
jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn().mockResolvedValue('greece') }));
jest.mock('@/lib/auth', () => ({ hasRight: jest.fn().mockResolvedValue(false) }));
jest.mock('@/lib/db/cityRealm', () => ({ isCityOfRealm: jest.fn(async (cityId: string) => cityId === 'athens') }));
jest.mock('@/lib/cache/queries', () => ({
    getPeopleOfCityForContentCached: jest.fn().mockResolvedValue([]),
    getPartiesForCityCached: jest.fn().mockResolvedValue([]),
    getSubjectsForMeetingCached: jest.fn().mockResolvedValue([]),
    getSubjectStatisticsCached: jest.fn().mockResolvedValue({}),
}));

import { getMeetingDataCore } from '@/lib/getMeetingData';
import { getCouncilMeeting } from '@/lib/db/meetings';
import { getTranscript } from '@/lib/db/transcript';
import { getCity } from '@/lib/db/cities';
import { getMeetingTaskStatus } from '@/lib/db/tasks';
import { getSubjectsForMeetingCached } from '@/lib/cache/queries';
import { hasRight } from '@/lib/auth';
import { roleHasRight, type Right } from '@/lib/auth/rights';
import type { GrantRole } from '@prisma/client';
import { meetingTranscriptIsPublic } from '@/lib/db/sharing/publicContent';

const transcriptPublic = meetingTranscriptIsPublic as jest.Mock;

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    (getTranscript as jest.Mock).mockResolvedValue([]);
    (getCity as jest.Mock).mockResolvedValue({ id: 'athens' });
});

describe('getMeetingDataCore transcriptHiddenForReview', () => {
    it('reads the review rule while the meeting is still loading', async () => {
        let resolveMeeting: (value: unknown) => void = () => undefined;
        (getCouncilMeeting as jest.Mock).mockReturnValue(new Promise(resolve => { resolveMeeting = resolve; }));
        (getMeetingTaskStatus as jest.Mock).mockResolvedValue({ humanReview: false });
        transcriptPublic.mockResolvedValue(false);

        const pending = getMeetingDataCore('athens', 'm1');
        await new Promise(resolve => setImmediate(resolve));

        expect(transcriptPublic).toHaveBeenCalledWith('athens', 'm1');
        resolveMeeting({ id: 'm1', administrativeBodyId: 'b1' });
        await expect(pending).resolves.toMatchObject({ transcriptHiddenForReview: true });
    });

    it('shows the transcript that the review rule makes public', async () => {
        (getCouncilMeeting as jest.Mock).mockResolvedValue({ id: 'm2', administrativeBodyId: 'b1' });
        (getMeetingTaskStatus as jest.Mock).mockResolvedValue({ humanReview: true });
        transcriptPublic.mockResolvedValue(true);

        await expect(getMeetingDataCore('athens', 'm2')).resolves.toMatchObject({ transcriptHiddenForReview: false });
    });
});

describe('getMeetingDataCore votes', () => {
    it.each(['admin', 'records'] as const)('gives a reader and the role %s the votes that each may see, from one shared fetch', async (role) => {
        (getCouncilMeeting as jest.Mock).mockResolvedValue({ id: 'm3', administrativeBodyId: 'b1' });
        (getMeetingTaskStatus as jest.Mock).mockResolvedValue({ humanReview: true });
        transcriptPublic.mockResolvedValue(true);
        const person = { id: 'p1', name: 'Άννα Αλεξίου', roles: [] };
        (getSubjectsForMeetingCached as jest.Mock).mockResolvedValue([{ id: 's1', votes: [{ voteType: 'AGAINST', person }], attendance: [{ status: 'PRESENT', person }] }]);
        let viewer: GrantRole | null = null;
        // `drafts.read` stays false: it keys the shared fetch.
        (hasRight as jest.Mock).mockImplementation(async (right: Right) => right !== 'drafts.read' && viewer !== null && roleHasRight(viewer, right));

        const reader = getMeetingDataCore('athens', 'm3');
        viewer = role;
        const editor = getMeetingDataCore('athens', 'm3');

        // `viewer` was null when the first call asked.
        expect((await reader).subjects[0]).toMatchObject({ votes: [{ voteType: 'AGAINST', person: null }], attendance: [{ status: 'PRESENT', person: null }] });
        expect(JSON.stringify(await reader)).not.toContain('Αλεξίου');
        expect((await editor).subjects[0].votes[0].person).toEqual(person);
        expect(getCouncilMeeting).toHaveBeenCalledTimes(1);
        (hasRight as jest.Mock).mockResolvedValue(false);
    });
});
