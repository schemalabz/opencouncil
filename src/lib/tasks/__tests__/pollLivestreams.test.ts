/** @jest-environment node */

const mockMeetingFindMany = jest.fn();
const mockTaskFindMany = jest.fn();
jest.mock('../../db/prisma', () => ({
    __esModule: true,
    default: {
        councilMeeting: { findMany: (...args: unknown[]) => mockMeetingFindMany(...args) },
        taskStatus: { findMany: (...args: unknown[]) => mockTaskFindMany(...args) },
    },
}));

const mockAiChat = jest.fn();
jest.mock('../../ai', () => ({ aiChat: (...args: unknown[]) => mockAiChat(...args) }));

const mockResolveChannelId = jest.fn();
const mockListRecentChannelVideos = jest.fn();
jest.mock('../../youtube', () => ({
    resolveChannelId: (...args: unknown[]) => mockResolveChannelId(...args),
    listRecentChannelVideos: (...args: unknown[]) => mockListRecentChannelVideos(...args),
    watchUrl: (id: string) => `https://www.youtube.com/watch?v=${id}`,
}));

const mockCacheHas = jest.fn();
const mockCacheSetJSON = jest.fn();
const mockCacheIncrWindow = jest.fn();
const mockCacheDelete = jest.fn();
jest.mock('../../cache/valkey', () => ({
    cacheHas: (...args: unknown[]) => mockCacheHas(...args),
    cacheSetJSON: (...args: unknown[]) => mockCacheSetJSON(...args),
    cacheIncrWindow: (...args: unknown[]) => mockCacheIncrWindow(...args),
    cacheDelete: (...args: unknown[]) => mockCacheDelete(...args),
    cacheGetJSON: jest.fn(),
}));

const mockClaimAlertWindow = jest.fn();
jest.mock('../../cache/alertWindow', () => ({
    claimAlertWindow: (...args: unknown[]) => mockClaimAlertWindow(...args),
}));

const mockRequestTranscribeInternal = jest.fn();
jest.mock('../transcribeInternal', () => ({
    requestTranscribeInternal: (...args: unknown[]) => mockRequestTranscribeInternal(...args),
}));

const mockMatchedAlert = jest.fn().mockResolvedValue(undefined);
const mockMultiAlert = jest.fn().mockResolvedValue(undefined);
const mockExhaustedAlert = jest.fn().mockResolvedValue(undefined);
const mockFailingAlert = jest.fn().mockResolvedValue(undefined);
jest.mock('../../discord', () => ({
    sendLivestreamMatcherFailingAlert: (...args: unknown[]) => mockFailingAlert(...args),
    sendLivestreamMatchedAlert: (...args: unknown[]) => mockMatchedAlert(...args),
    sendLivestreamMultipleMeetingsAlert: (...args: unknown[]) => mockMultiAlert(...args),
    sendLivestreamRetriesExhaustedAlert: (...args: unknown[]) => mockExhaustedAlert(...args),
}));

// Mutable so individual tests can flip YOUTUBE_API_KEY off.
const mockEnv: { YOUTUBE_API_KEY?: string; NEXTAUTH_URL: string } = {
    YOUTUBE_API_KEY: 'test-key',
    NEXTAUTH_URL: 'http://test',
};
jest.mock('@/env.mjs', () => ({ env: mockEnv }));

import { pollLivestreamsForRecentMeetings, matchMeetingToVideo, plausibleRecordings } from '../pollLivestreams';

const CHANNEL = 'https://www.youtube.com/@cityofathens.youtube';

function meeting(overrides: Record<string, unknown> = {}) {
    return {
        id: 'm1',
        cityId: 'athens',
        name: '21η Τακτική Συνεδρίαση 10/06/2026',
        name_en: '21st Regular Council Session',
        dateTime: new Date('2026-06-10T18:00:00Z'),
        administrativeBodyId: 'council',
        administrativeBody: { name: 'Δημοτικό Συμβούλιο', youtubeChannelUrl: CHANNEL },
        city: { name: 'Athens', timezone: 'Europe/Athens' },
        subjects: [{ name: 'Subject A' }, { name: 'Subject B' }],
        ...overrides,
    };
}

const VIDEO = { videoId: 'v1', title: '21η Τακτική Συνεδρίαση 10/06/2026', publishedAt: '2026-06-10T20:00:00Z' };

function aiDecision(decision: Record<string, unknown>) {
    mockAiChat.mockResolvedValue({ result: decision, usage: {} });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockEnv.YOUTUBE_API_KEY = 'test-key';
    mockResolveChannelId.mockResolvedValue('UCchannel');
    mockListRecentChannelVideos.mockResolvedValue([VIDEO]);
    mockCacheHas.mockResolvedValue(false);
    mockCacheSetJSON.mockResolvedValue(true);
    mockCacheIncrWindow.mockResolvedValue({ count: 1, resetInMs: 1000 });
    mockCacheDelete.mockResolvedValue(undefined);
    mockClaimAlertWindow.mockResolvedValue(true);
    mockRequestTranscribeInternal.mockResolvedValue(undefined);
});

// processAgenda succeeded, no transcribe in flight.
function processAgendaDone(meetingId = 'm1', cityId = 'athens') {
    return [{ councilMeetingId: meetingId, cityId, type: 'processAgenda', status: 'succeeded' }];
}

/** processAgenda done plus `n` failed transcribe attempts. */
function withFailedTranscribes(n: number, meetingId = 'm1', cityId = 'athens') {
    return [
        ...processAgendaDone(meetingId, cityId),
        ...Array.from({ length: n }, () => ({ councilMeetingId: meetingId, cityId, type: 'transcribe', status: 'failed' })),
    ];
}

/**
 * Serves both taskStatus.findMany calls: the bulk candidacy query, and the narrow
 * failures-only query the give-up alert makes for its error text.
 */
function taskRows(bulk: unknown[], failureErrors: string[] = []) {
    mockTaskFindMany.mockImplementation((args: { where?: { status?: string } } = {}) =>
        Promise.resolve(
            args.where?.status === 'failed'
                ? failureErrors.map(failureReason => ({ failureReason }))
                : bulk,
        ),
    );
}

describe('matchMeetingToVideo', () => {
    it('short-circuits to no_match without calling the LLM when there are no videos', async () => {
        const result = await matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [],
        );
        expect(result.decision).toBe('no_match');
        expect(mockAiChat).not.toHaveBeenCalled();
    });

    it('passes the LLM decision through', async () => {
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.9, reasoning: 'aligned' });
        const result = await matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: ['s'] },
            [VIDEO],
        );
        expect(result).toEqual({ decision: 'match', videoId: 'v1', confidence: 0.9, reasoning: 'aligned' });
        expect(mockAiChat).toHaveBeenCalledTimes(1);
    });

    it('asks Sonnet 5.5 for an answer that follows the decision schema', async () => {
        aiDecision({ decision: 'no_match', videoId: null, confidence: 0.9, reasoning: 'none' });
        await matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [VIDEO],
        );
        expect(mockAiChat.mock.calls[0][2]).toMatchObject({
            model: 'claude-sonnet-5-5',
            maxTokens: 500,
            thinking: { type: 'between_tools' },
            effort: 'low',
            outputSchema: { required: ['decision', 'videoId', 'confidence', 'reasoning'], additionalProperties: false },
        });
    });

    it('sends a schema that structured outputs take: an enum, no number bounds', async () => {
        aiDecision({ decision: 'no_match', videoId: null, confidence: 0.9, reasoning: 'none' });
        await matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [VIDEO],
        );
        expect(mockAiChat.mock.calls[0][2].outputSchema).toEqual({
            type: 'object',
            properties: {
                decision: { type: 'string', enum: ['match', 'no_match', 'multiple_meetings'] },
                videoId: { type: ['string', 'null'] },
                confidence: { type: 'number' },
                reasoning: { type: 'string' },
            },
            required: ['decision', 'videoId', 'confidence', 'reasoning'],
            additionalProperties: false,
        });
    });

    it('rejects an answer that does not fit the schema', async () => {
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 85, reasoning: 'a percentage' });
        await expect(matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [VIDEO],
        )).rejects.toThrow("The matcher's answer does not fit its schema");
    });

    it('gives the matcher the start time and the length in minutes of each video', async () => {
        aiDecision({ decision: 'no_match', videoId: null, confidence: 0.9, reasoning: 'none' });
        await matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [{ ...VIDEO, startedAt: '2026-06-10T18:05:00Z', durationSec: 5430 }],
        );
        expect(JSON.parse(mockAiChat.mock.calls[0][1]).candidateVideos[0])
            .toMatchObject({ startedAt: '2026-06-10T18:05:00Z', lengthMinutes: 91 });
    });

    it('reads a null videoId as no video', async () => {
        aiDecision({ decision: 'no_match', videoId: null, confidence: 0.9, reasoning: 'none' });
        const result = await matchMeetingToVideo(
            { name: 'x', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [VIDEO],
        );
        expect(result.videoId).toBeUndefined();
    });
});

describe('plausibleRecordings', () => {
    const meetingTime = new Date('2026-06-10T18:00:00Z');
    const video = (overrides: Record<string, unknown>) => ({ ...VIDEO, ...overrides });

    it('drops a video that started more than 12 hours from the meeting', () => {
        const old = video({ videoId: 'old', startedAt: '2026-06-03T18:00:00Z', durationSec: 3 * 3600 });
        const current = video({ videoId: 'current', startedAt: '2026-06-10T17:55:00Z', durationSec: 3 * 3600 });
        expect(plausibleRecordings(meetingTime, [old, current]).map(v => v.videoId)).toEqual(['current']);
    });

    it('reads the start of the broadcast before the publish time', () => {
        // Published the next morning, but the stream began with the meeting.
        const stream = video({ publishedAt: '2026-06-11T09:00:00Z', startedAt: '2026-06-10T18:05:00Z' });
        expect(plausibleRecordings(meetingTime, [stream])).toHaveLength(1);
    });

    it('drops a stream that broke off within a minute, and keeps a two-minute meeting', () => {
        const brokenOff = video({ videoId: 'broken-off', startedAt: '2026-06-10T18:00:00Z', durationSec: 21 });
        const shortMeeting = video({ videoId: 'short-meeting', startedAt: '2026-06-10T18:05:00Z', durationSec: 116 });
        expect(plausibleRecordings(meetingTime, [brokenOff, shortMeeting]).map(v => v.videoId)).toEqual(['short-meeting']);
    });

    it('keeps a video with no start time or length, as a cache entry written before the fields', () => {
        expect(plausibleRecordings(meetingTime, [VIDEO])).toEqual([VIDEO]);
    });

    it('keeps a one-minute video that started exactly 12 hours before or after the meeting', () => {
        const before = video({ videoId: 'before', startedAt: '2026-06-10T06:00:00Z', durationSec: 60 });
        const after = video({ videoId: 'after', startedAt: '2026-06-11T06:00:00Z', durationSec: 60 });
        expect(plausibleRecordings(meetingTime, [before, after]).map(v => v.videoId)).toEqual(['before', 'after']);
    });

    it('keeps a video with no start time and no publish time', () => {
        expect(plausibleRecordings(meetingTime, [video({ publishedAt: '' })])).toHaveLength(1);
    });
});

describe('pollLivestreamsForRecentMeetings', () => {
    it('no-ops when YOUTUBE_API_KEY is unset', async () => {
        mockEnv.YOUTUBE_API_KEY = undefined;
        const summary = await pollLivestreamsForRecentMeetings();
        expect(summary.candidates).toBe(0);
        expect(mockMeetingFindMany).not.toHaveBeenCalled();
    });

    it('takes candidates in supported cities, and the meetings of a secondary body in any city (#829)', async () => {
        mockMeetingFindMany.mockResolvedValue([]);
        await pollLivestreamsForRecentMeetings();
        expect(mockMeetingFindMany.mock.calls[0][0].where).toMatchObject({
            AND: [{ OR: [{ city: { status: 'supported' } }, { administrativeBody: { type: 'youthCouncil' } }] }],
        });
    });

    // The rule reads the type: this youth council is set to the primary tier.
    // The operators' channel gets the alert, as for every body.
    it('takes a meeting of a body whose pipeline runs unattended without the agenda task (#829)', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({
            administrativeBody: { name: 'Δημοτικό Συμβούλιο Νέων', type: 'youthCouncil', tier: 'primary', youtubeChannelUrl: CHANNEL },
            subjects: [],
        })]);
        taskRows([]);
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.9, reasoning: 'aligned' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.candidates).toBe(1);
        expect(mockRequestTranscribeInternal).toHaveBeenCalledWith('https://www.youtube.com/watch?v=v1', 'm1', 'athens');
        expect(mockMatchedAlert).toHaveBeenCalledTimes(1);
    });

    it('leaves a meeting of an unattended body with a saved recording to the unattended pass (#829)', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({
            administrativeBody: { name: 'Δημοτικό Συμβούλιο Νέων', type: 'youthCouncil', youtubeChannelUrl: CHANNEL },
            youtubeUrl: 'https://www.youtube.com/watch?v=saved',
            subjects: [],
        })]);
        taskRows([]);

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.candidates).toBe(0);
        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
    });

    it('never takes a postponed, cancelled, by-circulation or unrecorded meeting as a candidate', async () => {
        mockMeetingFindMany.mockResolvedValue([]);
        await pollLivestreamsForRecentMeetings();
        // A postponed meeting in the window would take the stream of its new meeting.
        expect(mockMeetingFindMany.mock.calls[0][0].where).toMatchObject({
            scheduleStatus: { in: ['scheduled'] },
            // A meeting of unstated format can have a stream.
            OR: [{ format: null }, { format: { in: ['inPerson', 'remote', 'hybrid'] } }],
        });
    });

    it('triggers transcription and alerts on a confident match', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'title+date align' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).toHaveBeenCalledWith(
            'https://www.youtube.com/watch?v=v1', 'm1', 'athens',
        );
        expect(mockMatchedAlert).toHaveBeenCalledTimes(1);
        expect(summary.matched).toBe(1);
        expect(summary.results[0].action).toBe('transcribe_triggered');
    });

    it('does not transcribe when confidence is below threshold', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.5, reasoning: 'unsure' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(summary.matched).toBe(0);
        expect(summary.skipped).toBe(1);
    });

    it('ignores a videoId the channel did not actually return', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'hallucinated', confidence: 0.99, reasoning: 'made up' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(summary.matched).toBe(0);
        expect(summary.skipped).toBe(1);
    });

    it('alerts once for a multi-meeting stream and dedups via cache', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue(processAgendaDone());
        aiDecision({ decision: 'multiple_meetings', videoId: 'v1', confidence: 0.9, reasoning: 'λογοδοσία + τακτική' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockMultiAlert).toHaveBeenCalledTimes(1);
        expect(mockCacheSetJSON).toHaveBeenCalledWith(
            'oc:livestream:multi-alert:athens:m1', 1, expect.any(Number),
        );
        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(summary.multipleMeetings).toBe(1);
        expect(summary.results[0].action).toBe('alerted_multiple');
    });

    it('does not re-alert a multi-meeting stream already alerted', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue(processAgendaDone());
        mockCacheHas.mockResolvedValue(true);
        aiDecision({ decision: 'multiple_meetings', videoId: 'v1', confidence: 0.9, reasoning: 'combined' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockMultiAlert).not.toHaveBeenCalled();
        expect(mockCacheSetJSON).not.toHaveBeenCalled();
        expect(summary.results[0].action).toBe('alerted_multiple_skipped');
    });

    it('skips meetings without a succeeded processAgenda', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue([]); // no processAgenda
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'x' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.candidates).toBe(0);
        expect(mockAiChat).not.toHaveBeenCalled();
    });

    it('skips meetings with a transcribe already in flight', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue([
            ...processAgendaDone(),
            { councilMeetingId: 'm1', cityId: 'athens', type: 'transcribe', status: 'pending' },
        ]);

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.candidates).toBe(0);
        expect(mockAiChat).not.toHaveBeenCalled();
    });

    it('does not start a cancelled transcription again', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue([
            ...processAgendaDone(),
            { councilMeetingId: 'm1', cityId: 'athens', type: 'transcribe', status: 'cancelled' },
        ]);

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.candidates).toBe(0);
        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
    });

    it('dry run records a match without triggering transcription or alerts', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        mockTaskFindMany.mockResolvedValue(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'x' });

        const summary = await pollLivestreamsForRecentMeetings({ dryRun: true });

        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(mockMatchedAlert).not.toHaveBeenCalled();
        expect(summary.matched).toBe(1);
        expect(summary.results[0].action).toBe('dry_run');
    });

    it('stops auto-triggering after the attempt cap is spent on the same video', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://www.youtube.com/watch?v=v1' })]);
        taskRows(withFailedTranscribes(5), ['silent audio', 'silent audio', 'yt-dlp broke']);
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'same video again' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(mockExhaustedAlert).toHaveBeenCalledTimes(1);
        // Distinct messages only, so a repeated failure does not pad the alert.
        expect(mockExhaustedAlert.mock.calls[0][0]).toMatchObject({
            attempts: 5,
            errors: ['silent audio', 'yt-dlp broke'],
        });
        expect(mockCacheSetJSON).toHaveBeenCalledWith(
            'oc:livestream:exhausted-alert:athens:m1:v1', 1, expect.any(Number),
        );
        expect(summary.exhausted).toBe(1);
        expect(summary.results[0].action).toBe('alerted_exhausted');
    });

    it('recognises the attempted video through a non-canonical stored URL', async () => {
        // requestTranscribe stores whatever a human pasted, so the same video reaches us
        // spelled differently. Read as a new upload it would get an unlimited budget.
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://youtu.be/v1?t=42' })]);
        taskRows(withFailedTranscribes(5), ['silent audio']);
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'same video again' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(summary.exhausted).toBe(1);
    });

    it('does not re-alert a meeting whose budget was already reported spent', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://www.youtube.com/watch?v=v1' })]);
        taskRows(withFailedTranscribes(5));
        mockCacheHas.mockResolvedValue(true);
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'same video again' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockExhaustedAlert).not.toHaveBeenCalled();
        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(summary.results[0].action).toBe('alerted_exhausted_skipped');
    });

    it('still retries while the budget holds', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://www.youtube.com/watch?v=v1' })]);
        taskRows(withFailedTranscribes(4));
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'one attempt left' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).toHaveBeenCalledTimes(1);
        expect(mockExhaustedAlert).not.toHaveBeenCalled();
        expect(summary.matched).toBe(1);
    });

    it('gives a newly uploaded video a fresh budget even when the old one is spent', async () => {
        // youtubeUrl still points at the exhausted video; the channel now offers a different one.
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://www.youtube.com/watch?v=old' })]);
        taskRows(withFailedTranscribes(9));
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 're-upload' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).toHaveBeenCalledWith(
            'https://www.youtube.com/watch?v=v1', 'm1', 'athens',
        );
        expect(mockExhaustedAlert).not.toHaveBeenCalled();
        expect(summary.matched).toBe(1);
    });

    it('announces a match once per video rather than on every retry', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://www.youtube.com/watch?v=v1' })]);
        taskRows(withFailedTranscribes(1));
        mockCacheHas.mockResolvedValue(true); // already announced on an earlier tick
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'retry' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).toHaveBeenCalledTimes(1);
        expect(mockMatchedAlert).not.toHaveBeenCalled();
        expect(summary.results[0].action).toBe('transcribe_triggered');
    });

    it('has written the matched-alert marker by the time it returns', async () => {
        // A marker left to a detached promise can be dropped when the runtime freezes, and a lost
        // marker re-posts the alert this key exists to suppress.
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'x' });

        await pollLivestreamsForRecentMeetings();

        expect(mockMatchedAlert).toHaveBeenCalledTimes(1);
        expect(mockCacheSetJSON).toHaveBeenCalledWith(
            'oc:livestream:matched-alert:athens:m1:v1', 1, expect.any(Number),
        );
    });

    it('does not report a match as exhausted in a dry run', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting({ youtubeUrl: 'https://www.youtube.com/watch?v=v1' })]);
        taskRows(withFailedTranscribes(5));
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'same video again' });

        const summary = await pollLivestreamsForRecentMeetings({ dryRun: true });

        expect(mockExhaustedAlert).not.toHaveBeenCalled();
        expect(mockCacheSetJSON).not.toHaveBeenCalled();
        expect(summary.exhausted).toBe(1);
        expect(summary.results[0].action).toBe('dry_run');
    });

    it('resolves + lists each channel only once across meetings sharing it', async () => {
        mockMeetingFindMany.mockResolvedValue([
            meeting({ id: 'm1' }),
            meeting({ id: 'm2', name: '22η Ειδική Συνεδρίαση 18/06/2026', administrativeBodyId: 'committee' }),
        ]);
        mockTaskFindMany.mockResolvedValue([
            { councilMeetingId: 'm1', cityId: 'athens', type: 'processAgenda', status: 'succeeded' },
            { councilMeetingId: 'm2', cityId: 'athens', type: 'processAgenda', status: 'succeeded' },
        ]);
        aiDecision({ decision: 'no_match', confidence: 0.9, reasoning: 'none' });

        await pollLivestreamsForRecentMeetings();

        expect(mockResolveChannelId).toHaveBeenCalledTimes(1);
        expect(mockListRecentChannelVideos).toHaveBeenCalledTimes(1);
    });

    it('does not call the matcher when no video started near the meeting', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockListRecentChannelVideos.mockResolvedValue([{ ...VIDEO, startedAt: '2026-06-03T18:00:00Z' }]);

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockAiChat).not.toHaveBeenCalled();
        expect(summary.results[0]).toMatchObject({ decision: 'no_match', action: 'skipped' });
    });

    it('alerts once the same meeting has failed four polls in a row', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 4, resetInMs: 1000 });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockCacheIncrWindow).toHaveBeenCalledWith('oc:livestream:matcher-failures:athens:m1', 24 * 60 * 60 * 1000);
        expect(mockClaimAlertWindow).toHaveBeenCalledWith('oc:livestream:matcher-failing-alert:athens:m1', 24 * 60 * 60);
        expect(mockFailingAlert).toHaveBeenCalledTimes(1);
        expect(mockFailingAlert.mock.calls[0][0]).toEqual([
            expect.objectContaining({ meetingId: 'm1', cityName: 'Athens', failures: 4, error: 'overloaded' }),
        ]);
        expect(summary.errors).toBe(1);
    });

    it('does not alert before the fourth failure', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 3, resetInMs: 1000 });

        await pollLivestreamsForRecentMeetings();

        expect(mockClaimAlertWindow).not.toHaveBeenCalled();
        expect(mockFailingAlert).not.toHaveBeenCalled();
    });

    it('alerts past the fourth failure when the poll at the fourth did not', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 5, resetInMs: 1000 });

        await pollLivestreamsForRecentMeetings();

        expect(mockFailingAlert).toHaveBeenCalledTimes(1);
    });

    it('does not alert again while the run of failures has its alert', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 5, resetInMs: 1000 });
        mockClaimAlertWindow.mockResolvedValue(false);

        await pollLivestreamsForRecentMeetings();

        expect(mockFailingAlert).not.toHaveBeenCalled();
    });

    it('names every failing meeting of a run in one alert', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting(), meeting({ id: 'm2' })]);
        taskRows([...processAgendaDone(), ...processAgendaDone('m2')]);
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 4, resetInMs: 1000 });

        await pollLivestreamsForRecentMeetings();

        expect(mockFailingAlert).toHaveBeenCalledTimes(1);
        expect(mockFailingAlert.mock.calls[0][0].map((m: { meetingId: string }) => m.meetingId)).toEqual(['m1', 'm2']);
    });

    it('cuts the error in the alert to 200 characters', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('x'.repeat(500)));
        mockCacheIncrWindow.mockResolvedValue({ count: 4, resetInMs: 1000 });

        await pollLivestreamsForRecentMeetings();

        expect(mockFailingAlert.mock.calls[0][0][0].error).toHaveLength(200);
    });

    it('finishes the poll when the alert fails', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 4, resetInMs: 1000 });
        mockFailingAlert.mockRejectedValueOnce(new Error('discord is down'));

        await expect(pollLivestreamsForRecentMeetings()).resolves.toMatchObject({ errors: 1 });
    });

    it('clears the failure count and its alert when the matcher answers, a match included', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'x' });

        await pollLivestreamsForRecentMeetings();

        expect(mockCacheDelete).toHaveBeenCalledWith('oc:livestream:matcher-failures:athens:m1');
        expect(mockCacheDelete).toHaveBeenCalledWith('oc:livestream:matcher-failing-alert:athens:m1');
        expect(mockCacheIncrWindow).not.toHaveBeenCalled();
    });

    it('does not count a failed transcribe start, which the retry budget covers', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'x' });
        mockRequestTranscribeInternal.mockRejectedValue(new Error('Failed to start task'));

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.errors).toBe(1);
        expect(mockCacheIncrWindow).not.toHaveBeenCalled();
        expect(mockCacheDelete).toHaveBeenCalledWith('oc:livestream:matcher-failures:athens:m1');
    });

    it('counts a failed listing of the channel', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockListRecentChannelVideos.mockRejectedValue(new Error('quotaExceeded'));

        await pollLivestreamsForRecentMeetings();

        expect(mockCacheIncrWindow).toHaveBeenCalledWith('oc:livestream:matcher-failures:athens:m1', expect.any(Number));
    });

    it('neither counts nor alerts in a dry run', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        mockAiChat.mockRejectedValue(new Error('overloaded'));
        mockCacheIncrWindow.mockResolvedValue({ count: 4, resetInMs: 1000 });

        await pollLivestreamsForRecentMeetings({ dryRun: true });

        expect(mockCacheIncrWindow).not.toHaveBeenCalled();
        expect(mockCacheDelete).not.toHaveBeenCalled();
        expect(mockFailingAlert).not.toHaveBeenCalled();
    });
});

describe('a body with more than one sitting on a day (#579)', () => {
    const special = () => meeting({ id: 'm1', name: 'Ειδική Συνεδρίαση Λογοδοσίας', dateTime: new Date('2026-06-10T15:00:00Z') });
    const regular = () => meeting({ id: 'm2', name: '21η Τακτική Συνεδρίαση', dateTime: new Date('2026-06-10T16:00:00Z') });
    const bothReady = () => taskRows([...processAgendaDone('m1'), ...processAgendaDone('m2')]);
    const confidentMatch = () => aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.95, reasoning: 'aligned' });

    it('starts no sitting, and names every sitting of the day in one alert', async () => {
        mockMeetingFindMany.mockResolvedValue([regular(), special()]);
        bothReady();
        confidentMatch();
        // The marker is there once the first sitting has written it.
        mockCacheHas.mockImplementation(async () => mockCacheSetJSON.mock.calls.length > 0);

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(mockMultiAlert).toHaveBeenCalledTimes(1);
        expect(mockMultiAlert.mock.calls[0][0]).toMatchObject({
            video: { url: 'https://www.youtube.com/watch?v=v1', title: VIDEO.title },
            meetings: [expect.objectContaining({ meetingId: 'm1' }), expect.objectContaining({ meetingId: 'm2' })],
        });
        expect(mockCacheSetJSON).toHaveBeenCalledWith('oc:livestream:multi-alert:athens:m1', 1, expect.any(Number));
        expect(summary.results.map(r => r.action)).toEqual(['alerted_multiple', 'alerted_multiple_skipped']);
        expect(summary.multipleMeetings).toBe(2);
    });

    it('does not ask the matcher again once the alert of the day is out', async () => {
        mockMeetingFindMany.mockResolvedValue([regular(), special()]);
        bothReady();
        mockCacheHas.mockImplementation(async (key: string) => key === 'oc:livestream:multi-alert:athens:m1');

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockAiChat).not.toHaveBeenCalled();
        expect(mockMultiAlert).not.toHaveBeenCalled();
        expect(summary.results.map(r => r.action)).toEqual(['alerted_multiple_skipped', 'alerted_multiple_skipped']);
    });

    it('counts a sitting that is not a candidate: one that already has a transcription', async () => {
        mockMeetingFindMany.mockResolvedValue([regular(), special()]);
        taskRows([
            ...processAgendaDone('m2'),
            ...processAgendaDone('m1'),
            { councilMeetingId: 'm1', cityId: 'athens', type: 'transcribe', status: 'succeeded' },
        ]);
        confidentMatch();

        const summary = await pollLivestreamsForRecentMeetings();

        expect(summary.candidates).toBe(1);
        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(mockMultiAlert).toHaveBeenCalledTimes(1);
    });

    it('asks for the sittings of the candidate bodies a day around the window, cancelled ones left out', async () => {
        mockMeetingFindMany.mockResolvedValue([meeting()]);
        taskRows(processAgendaDone());
        confidentMatch();
        const before = Date.now();

        await pollLivestreamsForRecentMeetings();

        const where = mockMeetingFindMany.mock.calls[1][0].where;
        expect(where.administrativeBodyId).toEqual({ in: ['council'] });
        expect(before - where.dateTime.gte.getTime()).toBeGreaterThanOrEqual(36 * 3_600_000);
        expect(where.dateTime.lte.getTime() - before).toBeGreaterThanOrEqual(36 * 3_600_000);
        expect(where.scheduleStatus).toBeDefined();
        expect(where.noRecording).toBe(false);
    });

    it('starts a sitting when the other sitting of its body is on another day in the city', async () => {
        mockMeetingFindMany.mockResolvedValue([
            // 22:30 UTC on 10 June is 01:30 on 11 June in Athens; 20:30 UTC is still 10 June.
            meeting({ id: 'm1', dateTime: new Date('2026-06-10T22:30:00Z') }),
            meeting({ id: 'm2', dateTime: new Date('2026-06-10T20:30:00Z') }),
        ]);
        taskRows(processAgendaDone('m1'));
        confidentMatch();

        await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).toHaveBeenCalledWith('https://www.youtube.com/watch?v=v1', 'm1', 'athens');
        expect(mockMultiAlert).not.toHaveBeenCalled();
    });

    it('starts a sitting when the other meeting of the day is of another body', async () => {
        mockMeetingFindMany.mockResolvedValue([
            regular(),
            meeting({ id: 'c1', administrativeBodyId: 'committee', dateTime: new Date('2026-06-10T09:00:00Z') }),
        ]);
        taskRows(processAgendaDone('m2'));
        confidentMatch();

        await pollLivestreamsForRecentMeetings();

        expect(mockRequestTranscribeInternal).toHaveBeenCalledWith('https://www.youtube.com/watch?v=v1', 'm2', 'athens');
    });

    it('stays silent while the matcher finds no video for the sittings', async () => {
        mockMeetingFindMany.mockResolvedValue([regular(), special()]);
        bothReady();
        aiDecision({ decision: 'no_match', videoId: null, confidence: 0.9, reasoning: 'not yet' });

        const summary = await pollLivestreamsForRecentMeetings();

        expect(mockMultiAlert).not.toHaveBeenCalled();
        expect(summary.skipped).toBe(2);
    });

    it('sends no alert in a dry run', async () => {
        mockMeetingFindMany.mockResolvedValue([regular(), special()]);
        bothReady();
        confidentMatch();

        const summary = await pollLivestreamsForRecentMeetings({ dryRun: true });

        expect(mockMultiAlert).not.toHaveBeenCalled();
        expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        expect(summary.results.map(r => r.action)).toEqual(['dry_run', 'dry_run']);
    });
});

describe('a meeting of two bodies that sit together', () => {
    it('tells the matcher that a stream which names one of the two bodies is a match', async () => {
        aiDecision({ decision: 'match', videoId: 'v1', confidence: 0.9, reasoning: 'aligned' });
        await matchMeetingToVideo(
            { name: 'Δημοτική - Διαχειριστική Επιτροπή', name_en: 'x', dateTime: new Date(), administrativeBodyName: 'b', subjectNames: [] },
            [VIDEO],
        );
        expect(mockAiChat.mock.calls[0][0]).toContain('names only one of the two bodies is a normal "match"');
    });
});
