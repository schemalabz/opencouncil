import type { Realm } from '@prisma/client';

const mockEnv = {
    NEXTAUTH_URL: 'https://opencouncil.gr',
    DISCORD_WEBHOOK_URL: 'https://discord.test/webhook',
    NEXT_PUBLIC_BUILD_COMMIT_SHA: 'abcdef1234567890',
};
jest.mock('@/env.mjs', () => ({ env: mockEnv }));

const mockGetCityRealm = jest.fn<Promise<Realm | null>, [string]>();
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: (cityId: string) => mockGetCityRealm(cityId) }));

const mockHasGoogleAccount = jest.fn<Promise<boolean>, [string]>();
jest.mock('@/lib/db/accounts', () => ({ hasGoogleAccount: (userId: string) => mockHasGoogleAccount(userId) }));

let requestHost: string | null = null;
jest.mock('next/headers', () => ({
    headers: async () => {
        if (requestHost === null) throw new Error('headers() outside a request scope');
        return new Map([['host', requestHost]]);
    },
}));

import {
    sendMeetingCreatedAdminAlert,
    sendTaskAdminAlert,
    sendPollDecisionsBatchCompletedAlert,
    sendMinutesHeldForReadingAlert,
    sendUserOnboardedAdminAlert,
    sendLivestreamMatcherFailingAlert,
    sendAccountDeletedAdminAlert,
    sendLivestreamMultipleMeetingsAlert,
} from '../discord';
import { sendErrorAdminAlert } from '../discord-core';

/** The embed of the single Discord message the call under test posted. */
function postedEmbed() {
    const fetchMock = global.fetch as jest.Mock;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    return JSON.parse(fetchMock.mock.calls[0][1].body).embeds[0];
}

/** Every link target in the posted embed, in order. */
function postedLinks(): string[] {
    const fields = postedEmbed().fields as Array<{ value: string }>;
    return fields.flatMap(f => [...f.value.matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]));
}

beforeEach(() => {
    mockEnv.NEXTAUTH_URL = 'https://opencouncil.gr';
    requestHost = null;
    // The shared fixture below is a French city; tests that need another realm say so.
    mockGetCityRealm.mockResolvedValue('france');
    mockHasGoogleAccount.mockReset();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, statusText: 'OK' });
});

describe('alert links', () => {
    const meeting = {
        cityName: 'Rennes',
        meetingName: 'Conseil municipal',
        meetingDate: new Date('2026-09-08T18:00:00Z'),
        meetingId: 'cm-1',
        cityId: 'rennes',
    };

    it("links to the realm domain of the alert's city, not the configured host", async () => {
        await sendMeetingCreatedAdminAlert(meeting);
        expect(postedLinks()).toEqual(['https://opencouncil.fr/rennes/cm-1']);
    });

    it('keeps a Greek city on the Greek domain', async () => {
        mockGetCityRealm.mockResolvedValue('greece');
        await sendMeetingCreatedAdminAlert({ ...meeting, cityId: 'athens' });
        expect(postedLinks()).toEqual(['https://opencouncil.gr/athens/cm-1']);
    });

    it('carries the sub-path through to the right realm', async () => {
        mockGetCityRealm.mockResolvedValue('cyprus');
        await sendTaskAdminAlert({
            status: 'failed',
            taskType: 'summarize',
            cityName: 'Λευκωσία',
            meetingName: 'Ολομέλεια',
            taskId: 't-1',
            cityId: 'vouli',
            meetingId: 'cm-2',
        });
        expect(postedLinks()).toEqual(['https://opencouncil.cy/vouli/cm-2/admin']);
    });

    it('links each meeting of a batch to its own realm', async () => {
        const realmOf: Record<string, Realm> = { athens: 'greece', nis: 'serbia', rennes: 'france' };
        mockGetCityRealm.mockImplementation(async cityId => realmOf[cityId] ?? null);
        const meetingResult = {
            matches: 1, reassignments: 0, conflicts: 0, extractions: 0,
            unplaced: 0, suggested: 0, unmatchedSubjects: 0, readIssues: 0, unread: 0,
            status: 'succeeded' as const,
        };
        await sendPollDecisionsBatchCompletedAlert({
            succeededCount: 3, failedCount: 0, totalMatches: 3, totalReassignments: 0,
            totalConflicts: 0, totalExtractions: 0, totalUnplaced: 0, totalSuggested: 0,
            totalUnmatchedSubjects: 0, totalReadIssues: 0, totalUnread: 0,
            meetingBreakdown: [
                { ...meetingResult, cityId: 'athens', meetingId: 'a-1' },
                { ...meetingResult, cityId: 'nis', meetingId: 'n-1' },
                { ...meetingResult, cityId: 'rennes', meetingId: 'r-1', status: 'failed', error: 'boom' },
            ],
        });
        expect(postedLinks()).toEqual([
            'https://opencouncil.gr/athens/a-1/decisions',
            'https://opencouncil.rs/nis/n-1/decisions',
            'https://opencouncil.fr/rennes/r-1/admin',
        ]);
    });

    it('keeps a preview host, so alert links stay on the deployment under review', async () => {
        mockEnv.NEXTAUTH_URL = 'https://pr-42.opencouncil.dev';
        await sendMeetingCreatedAdminAlert(meeting);
        expect(postedLinks()).toEqual(['https://pr-42.opencouncil.dev/rennes/cm-1']);
    });

    it('still posts, on the configured host, when the realm lookup fails', async () => {
        mockGetCityRealm.mockRejectedValue(new Error('database is down'));
        await expect(sendMeetingCreatedAdminAlert(meeting)).resolves.toBeUndefined();
        expect(postedLinks()).toEqual(['https://opencouncil.gr/rennes/cm-1']);
    });
});

describe('decisions that we did not read', () => {
    it('shows in the poll alert, in orange, with a link to the meeting', async () => {
        await sendPollDecisionsBatchCompletedAlert({
            succeededCount: 1, failedCount: 0, totalMatches: 0, totalReassignments: 0,
            totalConflicts: 0, totalExtractions: 0, totalUnplaced: 0, totalSuggested: 0,
            totalUnmatchedSubjects: 0, totalReadIssues: 0, totalUnread: 2,
            meetingBreakdown: [{
                cityId: 'rennes', meetingId: 'cm-1', matches: 0, reassignments: 0, conflicts: 0, extractions: 0,
                unplaced: 0, suggested: 0, unmatchedSubjects: 0, readIssues: 0, unread: 2, status: 'succeeded',
            }],
        });
        expect(postedEmbed()).toMatchObject({ title: '📋 pollDecisions: 2 not read', color: 0xf39c12 });
        expect(postedEmbed().fields).toContainEqual({ name: 'Linked, not read', value: '2 (poll the meeting again)', inline: true });
        expect(JSON.stringify(postedEmbed().fields)).toContain('2 linked, not read');
        expect(postedLinks()).toEqual(['https://opencouncil.fr/rennes/cm-1/decisions']);
    });

    it('lists the first 20 meetings, and counts the rest', async () => {
        await sendMinutesHeldForReadingAlert(Array.from({ length: 23 }, (_, i) => ({ cityId: 'rennes', meetingId: `cm-${i}`, unread: 1 })));
        expect(postedEmbed().title).toContain('23 meeting(s)');
        expect(postedLinks()).toHaveLength(20);
        expect(JSON.stringify(postedEmbed().fields)).toContain('…and 3 more');
    });

    it('names each meeting whose minutes wait for us, in one message', async () => {
        await sendMinutesHeldForReadingAlert([{ cityId: 'rennes', meetingId: 'cm-1', unread: 1 }, { cityId: 'rennes', meetingId: 'cm-2', unread: 3 }]);
        expect(postedEmbed().title).toContain('2 meeting(s)');
        expect(postedEmbed().fields[0].value).toContain('— 3 not read');
        expect(postedLinks()).toEqual(['https://opencouncil.fr/rennes/cm-1/decisions', 'https://opencouncil.fr/rennes/cm-2/decisions']);
    });
});

describe('livestream matcher failing alert', () => {
    const failure = (meetingId: string) => ({
        cityId: 'rennes', cityName: 'Rennes', meetingId, meetingName: 'Conseil municipal', failures: 4, error: 'overloaded',
    });

    it('names the city of a single meeting, with its admin link and error', async () => {
        await sendLivestreamMatcherFailingAlert([failure('cm-1')]);
        const embed = postedEmbed();
        expect(embed.title).toContain('- rennes');
        expect(embed.fields).toHaveLength(1);
        expect(embed.fields[0].value).toContain('overloaded');
        expect(postedLinks()).toEqual(['https://opencouncil.fr/rennes/cm-1/admin']);
    });

    it('lists ten meetings and counts the rest', async () => {
        await sendLivestreamMatcherFailingAlert(Array.from({ length: 12 }, (_, i) => failure(`cm-${i}`)));
        const embed = postedEmbed();
        expect(embed.title).toContain('- 12 meetings');
        expect(embed.fields).toHaveLength(11);
        expect(embed.fields[10]).toMatchObject({ name: 'More meetings', value: '2 more meetings are not listed.' });
    });
});

describe('shared livestream alert', () => {
    const data = { cityId: 'rennes', cityName: 'Rennes', channelUrl: 'https://www.youtube.com/@rennes', reasoning: 'one stream' };
    const meeting = (meetingId: string) => ({ meetingId, meetingName: `Conseil ${meetingId}` });

    it('links every sitting of the day and the video', async () => {
        await sendLivestreamMultipleMeetingsAlert({
            ...data,
            video: { url: 'https://www.youtube.com/watch?v=v1', title: 'Conseil municipal' },
            meetings: [meeting('cm-1'), meeting('cm-2')],
        });
        const embed = postedEmbed();
        expect(embed.description).toContain('2 meetings on one day');
        expect(postedLinks()).toEqual([
            'https://opencouncil.fr/rennes/cm-1/admin',
            'https://opencouncil.fr/rennes/cm-2/admin',
            'https://www.youtube.com/watch?v=v1',
        ]);
    });

    it('describes a video whose title names several meetings, for a body with one sitting', async () => {
        await sendLivestreamMultipleMeetingsAlert({ ...data, meetings: [meeting('cm-1')] });
        expect(postedEmbed().description).toContain('more than one meeting');
    });
});

describe('user onboarded alert', () => {
    const field = (name: string) => (postedEmbed().fields as Array<{ name: string; value: string }>).find(f => f.name === name);

    it('says whether a Google account is linked when the user has signed in', async () => {
        mockHasGoogleAccount.mockResolvedValue(true);
        await sendUserOnboardedAdminAlert({ cityName: 'General', onboardingSource: 'profile', signedInUserId: 'u1' });
        expect(mockHasGoogleAccount).toHaveBeenCalledWith('u1');
        expect(field('Google Account')?.value).toBe('Linked');
        expect(field('Onboarding Source')?.value).toBe('Profile Form');
    });

    it('has no Google field for a user who has not signed in', async () => {
        await sendUserOnboardedAdminAlert({ cityName: 'Admin User', onboardingSource: 'admin_invite' });
        expect(mockHasGoogleAccount).not.toHaveBeenCalled();
        expect(field('Google Account')).toBeUndefined();
    });

    it('still posts, without the field, when the lookup fails', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        mockHasGoogleAccount.mockRejectedValue(new Error('db down'));
        await sendUserOnboardedAdminAlert({ cityId: 'athens', cityName: 'Athens', onboardingSource: 'petition', signedInUserId: 'u1' });
        expect(field('Google Account')).toBeUndefined();
        expect(field('Onboarding Source')?.value).toBe('Petition');
    });
});

describe('error alert footer', () => {
    it('names the host the failing request arrived on', async () => {
        await sendErrorAdminAlert({ category: 'infra', kind: 'request-error', subject: null, source: 'App Router render', error: 'boom', host: 'opencouncil.fr' });
        expect(postedEmbed().footer.text).toBe('commit abcdef1 · https://opencouncil.gr · via opencouncil.fr');
    });

    it("falls back to the current request's host when the caller passes none", async () => {
        requestHost = 'opencouncil.rs';
        await sendErrorAdminAlert({ category: 'infra', kind: 'request-error', subject: null, source: 'App Router route', error: 'boom' });
        expect(postedEmbed().footer.text).toBe('commit abcdef1 · https://opencouncil.gr · via opencouncil.rs');
    });

    it('falls back to the deployment URL outside a request scope', async () => {
        await sendErrorAdminAlert({ category: 'infra', kind: 'search-failed', subject: null, source: 'Search', error: 'boom' });
        expect(postedEmbed().footer.text).toBe('commit abcdef1 · https://opencouncil.gr');
    });

    it('never lets a caller-supplied host displace the deployment identity', async () => {
        await sendErrorAdminAlert({ category: 'infra', kind: 'request-error', subject: null, source: 'App Router render', error: 'boom', host: 'attacker.example' });
        const text = postedEmbed().footer.text;
        expect(text).toContain('https://opencouncil.gr');
        expect(text).toContain('via attacker.example');
    });

    it('falls back to the instance for an empty host, rather than dropping it', async () => {
        await sendErrorAdminAlert({ category: 'infra', kind: 'search-failed', subject: null, source: 'Search', error: 'boom', host: '' });
        expect(postedEmbed().footer.text).toBe('commit abcdef1 · https://opencouncil.gr');
    });

    it('caps a caller-supplied host at a hostname length', async () => {
        await sendErrorAdminAlert({ category: 'infra', kind: 'search-failed', subject: null, source: 'Search', error: 'boom', host: 'a'.repeat(400) });
        const text = postedEmbed().footer.text as string;
        expect(text).toContain(`via ${'a'.repeat(253)}`);
        expect(text).not.toContain('a'.repeat(254));
    });

    it('keeps the preview PR in the footer', async () => {
        mockEnv.NEXTAUTH_URL = 'https://pr-42.opencouncil.dev';
        await sendErrorAdminAlert({ category: 'infra', kind: 'request-error', subject: null, source: 'App Router render', error: 'boom', host: 'pr-42.opencouncil.dev' });
        // The instance already names this host, so `via` adds nothing.
        expect(postedEmbed().footer.text).toBe('pr-42 · commit abcdef1 · https://pr-42.opencouncil.dev');
    });
});

describe('sendAccountDeletedAdminAlert', () => {
    type Embed = { title: string; description: string; footer: { text: string }; fields: { name: string; value: string }[] };
    const embeds = (): Embed[] => (global.fetch as jest.Mock).mock.calls.map(([, init]) => JSON.parse(init.body).embeds[0]);
    const roleFields = (embed: Embed) => embed.fields.filter((field) => field.name === 'Roles');
    const manyRoles = (count: number) => Array.from({ length: count }, (_, i) => ({ role: 'records' as const, scope: `Council ${i}, ${'x'.repeat(40)}` }));

    it('lists a few roles in one field of one message', async () => {
        await sendAccountDeletedAdminAlert({ deletedBy: 'self', roles: [{ role: 'admin', scope: 'Chania' }, { role: 'viewer', scope: 'Athens' }] });

        expect(postedEmbed().title).toBe('🗑️ Account Deleted');
        expect(roleFields(postedEmbed()).map((field) => field.value)).toEqual(['admin · Chania\nviewer · Athens']);
    });

    it.each([[40, 1], [200, 3]])('keeps every one of %i roles, in %i message(s) inside the limits of Discord', async (count, messages) => {
        const roles = manyRoles(count);
        await sendAccountDeletedAdminAlert({ deletedBy: 'superadmin', roles });

        const posted = embeds();
        expect(posted).toHaveLength(messages);
        const fields = posted.flatMap(roleFields);
        expect(fields.flatMap((field) => field.value.split('\n'))).toEqual(roles.map((held) => `${held.role} · ${held.scope}`));
        for (const field of fields) expect(field.value.length).toBeLessThanOrEqual(1024);
        for (const embed of posted) {
            const size = embed.title.length + embed.description.length + embed.footer.text.length
                + embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);
            expect(size).toBeLessThanOrEqual(6000);
        }
    });
});
