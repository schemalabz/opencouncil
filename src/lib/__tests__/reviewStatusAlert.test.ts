/** @jest-environment node */
// The text of the daily review status. Its channel is in alertCategories.test.ts.
jest.mock('server-only', () => ({}));
jest.mock('@/env.mjs', () => ({ env: { NEXTAUTH_URL: 'https://opencouncil.gr', DISCORD_WEBHOOK_URL: 'https://discord.test/shared' } }));
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: async () => 'greece' }));
jest.mock('@/lib/db/accounts', () => ({ hasGoogleAccount: async () => true }));
jest.mock('next/headers', () => ({ headers: async () => new Map() }));

import { sendReviewStatusAlert } from '../discord';

const HOUR = 60 * 60 * 1000;
const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    global.fetch = fetchMock;
});
const embed = () => JSON.parse(fetchMock.mock.calls[0][1].body).embeds[0];

it('says how much is left, who has it, and what moved yesterday', async () => {
    await sendReviewStatusAlert({
        transcripts: 7, leftMs: 29.5 * HOUR, overdue: 1, dueToday: 2,
        reviewers: [
            { name: 'Maria', transcripts: 5, leftMs: 26 * HOUR },
            { name: 'Nikos', transcripts: 1, leftMs: 0.5 * HOUR },
        ],
        unassigned: { transcripts: 1, leftMs: 3 * HOUR },
        yesterday: { newMs: 6 * HOUR, reviewedMs: 4.5 * HOUR },
    });

    expect(embed()).toMatchObject({ title: '📋 Reviews: 29h 30m left in 7 transcripts', color: 0xf39c12 });
    expect(embed().description).toBe([
        '1 past the deadline · 2 due today',
        '',
        '**Maria**: 26h · 5 transcripts',
        '**Nikos**: 30m · 1 transcript',
        '**Unassigned**: 3h · 1 transcript',
        '',
        'Yesterday: 6h new, 4h 30m completed',
        '[Open the reviews](https://opencouncil.gr/admin/reviews)',
    ].join('\n'));
});

it('is green, with no line for unassigned transcripts, when none is late and each has a reviewer', async () => {
    await sendReviewStatusAlert({
        transcripts: 2, leftMs: 5 * HOUR, overdue: 0, dueToday: 1,
        reviewers: [{ name: 'Maria', transcripts: 2, leftMs: 5 * HOUR }],
        unassigned: { transcripts: 0, leftMs: 0 },
        yesterday: { newMs: 0, reviewedMs: 3 * HOUR },
    });

    expect(embed()).toMatchObject({ title: '📋 Reviews: 5h left in 2 transcripts', color: 0x00ff00 });
    expect(embed().description).toBe([
        '0 past the deadline · 1 due today',
        '',
        '**Maria**: 5h · 2 transcripts',
        '',
        'Yesterday: 0m new, 3h completed',
        '[Open the reviews](https://opencouncil.gr/admin/reviews)',
    ].join('\n'));
});

it('names the transcript that waits when its last edit is at the end and no time is left', async () => {
    await sendReviewStatusAlert({
        transcripts: 1, leftMs: 0, overdue: 1, dueToday: 0,
        reviewers: [{ name: 'Maria', transcripts: 1, leftMs: 0 }],
        unassigned: { transcripts: 0, leftMs: 0 },
        yesterday: { newMs: 0, reviewedMs: 0 },
    });
    expect(embed().title).toBe('📋 Reviews: 0m left in 1 transcript');
});

it('still goes out when nothing waits', async () => {
    await sendReviewStatusAlert({
        transcripts: 0, leftMs: 0, overdue: 0, dueToday: 0, reviewers: [],
        unassigned: { transcripts: 0, leftMs: 0 }, yesterday: { newMs: 0, reviewedMs: 2 * HOUR },
    });
    expect(embed()).toMatchObject({ title: '📋 Reviews: nothing waits (last 30 days)', color: 0x00ff00 });
    expect(embed().description).toContain('No transcript of a meeting in the last 30 days waits for a review.');
});
