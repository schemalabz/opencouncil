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
const mockListLiveChannelStreams = jest.fn();
jest.mock('../../youtube', () => ({
    resolveChannelId: (...args: unknown[]) => mockResolveChannelId(...args),
    listRecentChannelVideos: (...args: unknown[]) => mockListRecentChannelVideos(...args),
    listLiveChannelStreams: (...args: unknown[]) => mockListLiveChannelStreams(...args),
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
const mockRestartAlert = jest.fn().mockResolvedValue(undefined);
const mockExhaustedAlert = jest.fn().mockResolvedValue(undefined);
const mockFailingAlert = jest.fn().mockResolvedValue(undefined);
jest.mock('../../discord', () => ({
    sendLivestreamMatcherFailingAlert: (...args: unknown[]) => mockFailingAlert(...args),
    sendLivestreamMatchedAlert: (...args: unknown[]) => mockMatchedAlert(...args),
    sendLivestreamMultipleMeetingsAlert: (...args: unknown[]) => mockMultiAlert(...args),
    sendLivestreamRestartAlert: (...args: unknown[]) => mockRestartAlert(...args),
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
        administrativeBody: { name: 'Δημοτικό Συμβούλιο', youtubeChannelUrl: CHANNEL },
        city: { name: 'Athens' },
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
    mockListLiveChannelStreams.mockResolvedValue([]);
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
            temperature: null,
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
    describe('livestream restarts', () => {
        const initial = {
            ...VIDEO, broadcastStartedAt: '2026-06-10T18:00:00Z', broadcastEndedAt: '2026-06-10T18:03:11Z',
            durationSec: 191,
        };
        const restart = { ...VIDEO, videoId: 'v2', broadcastStartedAt: '2026-06-10T18:06:46Z' };

        function matchFirstCandidate() {
            mockAiChat.mockImplementation(async (_system: string, prompt: string) => ({
                result: {
                    decision: 'match', videoId: JSON.parse(prompt).candidateVideos[0].videoId,
                    confidence: 0.95, reasoning: 'aligned',
                },
            }));
        }

        beforeEach(() => {
            jest.useFakeTimers({ now: new Date('2026-06-10T18:07:00Z') });
            mockMeetingFindMany.mockResolvedValue([meeting()]);
            taskRows(processAgendaDone());
            mockListRecentChannelVideos.mockResolvedValue([initial]);
            matchFirstCandidate();
        });

        afterEach(() => jest.useRealTimers());

        it('defers the false start and blocks transcription when its replacement is still live', async () => {
            await pollLivestreamsForRecentMeetings();
            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
            expect(mockListLiveChannelStreams).not.toHaveBeenCalled();

            jest.setSystemTime(new Date('2026-06-10T18:22:00Z'));
            mockListLiveChannelStreams.mockResolvedValue([restart]);
            await pollLivestreamsForRecentMeetings();

            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
            expect(mockRestartAlert).toHaveBeenCalledWith(expect.objectContaining({
                videoUrls: ['https://www.youtube.com/watch?v=v1', 'https://www.youtube.com/watch?v=v2'],
            }));

            mockCacheHas.mockImplementation(async (key: string) => key.includes('restart-alert:'));
            mockListLiveChannelStreams.mockResolvedValue([]);
            await pollLivestreamsForRecentMeetings();
            expect(mockRestartAlert).toHaveBeenCalledTimes(1);
            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        });

        it('blocks a short replacement already in uploads, even when the matcher picks that replacement', async () => {
            const finished = { ...VIDEO, ...restart, broadcastEndedAt: '2026-06-10T18:08:46Z' };
            mockListRecentChannelVideos.mockResolvedValue([finished, initial]);
            jest.setSystemTime(new Date('2026-06-10T18:25:00Z'));
            await pollLivestreamsForRecentMeetings();
            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
            expect(mockRestartAlert).toHaveBeenCalledTimes(1);
        });

        it('queues a single stream on the next 15-minute tick', async () => {
            await pollLivestreamsForRecentMeetings();
            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
            jest.setSystemTime(new Date('2026-06-10T18:22:00Z'));
            await pollLivestreamsForRecentMeetings();
            expect(mockRequestTranscribeInternal).toHaveBeenCalledTimes(1);
        });

        it('alerts after four consecutive live-search failures', async () => {
            mockListLiveChannelStreams.mockRejectedValue(new Error('quota exceeded'));
            for (let attempt = 1; attempt <= 4; attempt++) {
                jest.setSystemTime(new Date(Date.parse('2026-06-10T18:07:00Z') + attempt * 900_000));
                mockCacheIncrWindow.mockResolvedValue({ count: attempt, resetInMs: 1000 });
                const result = await pollLivestreamsForRecentMeetings();
                expect(result.errors).toBe(1);
                expect(mockFailingAlert).toHaveBeenCalledTimes(attempt === 4 ? 1 : 0);
            }
            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
            expect(mockFailingAlert).toHaveBeenCalledWith([expect.objectContaining({ error: 'quota exceeded' })]);
        });

        it('reports the stream IDs without alerting or claiming the marker in a dry run', async () => {
            jest.setSystemTime(new Date('2026-06-10T18:22:00Z'));
            mockListLiveChannelStreams.mockResolvedValue([restart]);
            const result = await pollLivestreamsForRecentMeetings({ dryRun: true });
            expect(result.results[0]).toMatchObject({ action: 'restart_manual', restartVideoIds: ['v1', 'v2'] });
            expect(mockRestartAlert).not.toHaveBeenCalled();
            expect(mockClaimAlertWindow).not.toHaveBeenCalled();
            expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
        });

        it.each([[0, true], [5, true], [10, true], [20, false]])(
            'replays the July 22 Chania polls with a %i-minute uploads delay (restart detected: %s)',
            async (delay, detected) => {
                const date = '2026-07-22';
                const parts = [
                    ['E086AuZdc6s', '12:55:35', '15:48:56'],
                    ['QccCnGYPIWY', '15:52:19', '15:59:52'],
                    ['diXX_x6QsRc', '16:08:23', '17:37:39'],
                ].map(([videoId, start, end]) => ({
                    ...VIDEO, videoId, startedAt: `${date}T${start}Z`,
                    broadcastStartedAt: `${date}T${start}Z`, broadcastEndedAt: `${date}T${end}Z`,
                }));
                mockMeetingFindMany.mockResolvedValue([meeting({ dateTime: new Date(`${date}T13:00:00Z`) })]);
                for (let time = Date.parse(`${date}T15:45:00Z`); time <= Date.parse(`${date}T16:15:00Z`); time += 900_000) {
                    jest.setSystemTime(time);
                    mockListRecentChannelVideos.mockResolvedValue(parts.filter(part =>
                        Date.parse(part.broadcastEndedAt) + delay * 60_000 <= time));
                    mockListLiveChannelStreams.mockResolvedValue(parts.filter(part =>
                        Date.parse(part.broadcastStartedAt) <= time && time < Date.parse(part.broadcastEndedAt)));
                    await pollLivestreamsForRecentMeetings();
                    if (time < Date.parse(`${date}T16:15:00Z`)) expect(mockRequestTranscribeInternal).not.toHaveBeenCalled();
                }
                expect(mockRequestTranscribeInternal).toHaveBeenCalledTimes(detected ? 0 : 1);
                expect(mockRestartAlert).toHaveBeenCalledTimes(detected ? 1 : 0);
                if (detected) expect(mockRestartAlert).toHaveBeenCalledWith(expect.objectContaining({
                    channelUrl: CHANNEL,
                    videoUrls: parts.map(({ videoId }) => `https://www.youtube.com/watch?v=${videoId}`),
                }));
            },
        );

        it('ignores a 40-second false start before the full recording', async () => {
            const full = { ...restart, broadcastStartedAt: '2026-06-10T18:02:00Z', broadcastEndedAt: '2026-06-10T19:30:00Z' };
            mockListRecentChannelVideos.mockResolvedValue([
                { ...initial, durationSec: 40, broadcastEndedAt: '2026-06-10T18:00:40Z' }, full,
            ]);
            jest.setSystemTime(new Date('2026-06-10T19:45:00Z'));
            await pollLivestreamsForRecentMeetings();
            expect(mockRequestTranscribeInternal).toHaveBeenCalledWith('https://www.youtube.com/watch?v=v2', 'm1', 'athens');
            expect(mockRestartAlert).not.toHaveBeenCalled();
        });

        it.each([
            ['Zografou', '2026-12-08', ['ejHgCPLjU6Y', '44η Δημοτική Επιτροπή', '19:29', '20:19'], ['eA7_NPpx-SA', '18ο Δημοτικό Συμβούλιο', '20:29', '23:38']],
            ['Argos', '2026-11-10', ['Vmn5DBL6uxo', '31η συνεδρίαση Δημοτικού Συμβουλίου', '14:12', '16:20'], ['C3LkSdelLNs', '32η συνεδρίαση Δημοτικού Συμβουλίου', '16:22', '16:35']],
        ])('transcribes each of two separate meetings in %s from its own stream', async (_city, date, first, second) => {
            const recordings = [first, second].map(([videoId, title, start, end]) => ({
                videoId, title, publishedAt: `${date}T${end}:00+02:00`,
                broadcastStartedAt: `${date}T${start}:00+02:00`, broadcastEndedAt: `${date}T${end}:00+02:00`,
            }));
            mockMeetingFindMany.mockResolvedValue(recordings.map((video, index) => meeting({
                id: `m${index + 1}`, dateTime: new Date(video.broadcastStartedAt), name: video.title,
                sessionNumber: Number.parseInt(video.title, 10),
                administrativeBody: {
                    name: video.title.includes('Επιτροπή') ? 'Δημοτική Επιτροπή' : 'Δημοτικό Συμβούλιο',
                    youtubeChannelUrl: CHANNEL,
                },
            })));
            taskRows([...processAgendaDone('m1'), ...processAgendaDone('m2')]);
            mockListRecentChannelVideos.mockResolvedValue(recordings);
            mockAiChat.mockImplementation(async (_system: string, raw: string) => {
                const prompt = JSON.parse(raw);
                const own = recordings.find(video => Number.parseInt(video.title, 10) === prompt.meeting.sessionNumber)!;
                const candidate = prompt.candidateVideos.find((video: { videoId: string }) => video.videoId === own.videoId);
                return { result: {
                    decision: candidate ? 'match' : 'no_match', videoId: candidate?.videoId ?? null,
                    confidence: 0.95, reasoning: 'body or session number',
                } };
            });
            jest.setSystemTime(new Date(Date.parse(recordings[1].broadcastEndedAt) + 900_000));
            await pollLivestreamsForRecentMeetings();
            expect(mockRequestTranscribeInternal).toHaveBeenCalledTimes(2);
            recordings.forEach((video, index) => expect(mockRequestTranscribeInternal).toHaveBeenCalledWith(
                `https://www.youtube.com/watch?v=${video.videoId}`, `m${index + 1}`, 'athens',
            ));
            expect(mockRestartAlert).not.toHaveBeenCalled();
        });

        it('queues the Zografou committee while the council is live, then queues the council from its own archive', async () => {
            const committeeTitle = '44η Δημοτική Επιτροπή';
            const councilTitle = '18ο Δημοτικό Συμβούλιο';
            const committee = {
                videoId: 'ejHgCPLjU6Y', title: committeeTitle,
                publishedAt: '2026-12-08T20:19:00+02:00',
                broadcastStartedAt: '2026-12-08T19:29:00+02:00',
                broadcastEndedAt: '2026-12-08T20:19:00+02:00',
            };
            const liveCouncil = {
                videoId: 'eA7_NPpx-SA', title: councilTitle,
                publishedAt: '2026-12-08T20:29:00+02:00',
                broadcastStartedAt: '2026-12-08T20:29:00+02:00',
            };
            const council = { ...liveCouncil, broadcastEndedAt: '2026-12-08T23:38:00+02:00' };
            mockMeetingFindMany.mockResolvedValue([
                meeting({ id: 'committee', cityId: 'zografou', name: committeeTitle, sessionNumber: 44,
                    dateTime: new Date(committee.broadcastStartedAt),
                    administrativeBody: { name: 'Δημοτική Επιτροπή', youtubeChannelUrl: CHANNEL } }),
                meeting({ id: 'council', cityId: 'zografou', name: councilTitle, sessionNumber: 18,
                    dateTime: new Date(council.broadcastStartedAt),
                    administrativeBody: { name: 'Δημοτικό Συμβούλιο', youtubeChannelUrl: CHANNEL } }),
            ]);
            const agendaRows = [...processAgendaDone('committee', 'zografou'), ...processAgendaDone('council', 'zografou')];
            taskRows(agendaRows);
            mockAiChat.mockImplementation(async (_system: string, raw: string) => {
                const prompt = JSON.parse(raw);
                const own = prompt.meeting.sessionNumber === 44 ? committee : council;
                const matches = prompt.candidateVideos.some((video: { videoId: string }) => video.videoId === own.videoId);
                return { result: {
                    decision: matches ? 'match' : 'no_match', videoId: matches ? own.videoId : null,
                    confidence: 0.95, reasoning: 'different bodies and session numbers',
                } };
            });

            jest.setSystemTime(new Date('2026-12-08T20:45:00+02:00'));
            mockListRecentChannelVideos.mockResolvedValue([committee]);
            mockListLiveChannelStreams.mockResolvedValue([liveCouncil]);
            await pollLivestreamsForRecentMeetings();

            expect(mockRequestTranscribeInternal.mock.calls).toEqual([
                ['https://www.youtube.com/watch?v=ejHgCPLjU6Y', 'committee', 'zografou'],
            ]);
            expect(mockAiChat.mock.calls.map(([, raw]) => JSON.parse(raw))).toContainEqual(expect.objectContaining({
                meeting: expect.objectContaining({ sessionNumber: 44 }),
                matchedRecording: expect.objectContaining({ title: committeeTitle }),
                candidateVideos: [expect.objectContaining({ videoId: liveCouncil.videoId, title: councilTitle })],
            }));
            expect(mockRestartAlert).not.toHaveBeenCalled();

            taskRows([...agendaRows, {
                councilMeetingId: 'committee', cityId: 'zografou', type: 'transcribe', status: 'succeeded',
            }]);
            jest.setSystemTime(new Date('2026-12-09T00:00:00+02:00'));
            mockListRecentChannelVideos.mockResolvedValue([council, committee]);
            mockListLiveChannelStreams.mockResolvedValue([]);
            await pollLivestreamsForRecentMeetings();

            expect(mockRequestTranscribeInternal.mock.calls).toEqual([
                ['https://www.youtube.com/watch?v=ejHgCPLjU6Y', 'committee', 'zografou'],
                ['https://www.youtube.com/watch?v=eA7_NPpx-SA', 'council', 'zografou'],
            ]);
            expect(mockRestartAlert).not.toHaveBeenCalled();
        });
    });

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
        mockCacheHas.mockImplementation(async (key: string) => key.includes(':multi-alert:'));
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
        mockCacheHas.mockImplementation(async (key: string) => key.includes(':exhausted-alert:'));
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
        mockCacheHas.mockImplementation(async (key: string) => key.includes(':matched-alert:'));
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
            meeting({ id: 'm2', name: '22η Ειδική Συνεδρίαση 18/06/2026' }),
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
