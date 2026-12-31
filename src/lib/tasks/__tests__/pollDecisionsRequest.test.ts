/** @jest-environment node */

/**
 * The one text field the decision matcher reads per subject (#616): the
 * verbatim agenda title when the subject has one, else the summary name.
 */

const mockCouncilMeetingFindUnique = jest.fn();
const mockUtteranceGroupBy = jest.fn().mockResolvedValue([]);
const mockDecisionFindMany = jest.fn().mockResolvedValue([]);
const mockDecisionCandidateFindMany = jest.fn().mockResolvedValue([]);
const mockStartTask = jest.fn().mockResolvedValue({ id: 'task-1' });
const mockGetPeopleForMeeting = jest.fn().mockResolvedValue([]);
const mockTaskStatusFindMany = jest.fn().mockResolvedValue([]);
const mockWithRight = jest.fn();
const mockGetCurrentUser = jest.fn();

jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: {
        councilMeeting: { findUnique: (...args: unknown[]) => mockCouncilMeetingFindUnique(...args) },
        utterance: { groupBy: (...args: unknown[]) => mockUtteranceGroupBy(...args) },
        decision: { findMany: (...args: unknown[]) => mockDecisionFindMany(...args) },
        decisionCandidate: { findMany: (...args: unknown[]) => mockDecisionCandidateFindMany(...args) },
        taskStatus: { findUnique: jest.fn(), findMany: (...args: unknown[]) => mockTaskStatusFindMany(...args), create: jest.fn(), update: jest.fn() },
        subject: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn() },
        $transaction: jest.fn(),
    },
}));
jest.mock('@/env.mjs', () => ({ env: { NEXTAUTH_URL: 'http://test', TASK_API_URL: 'http://test', TASK_API_KEY: 'key' } }));
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));
jest.mock('@/lib/auth', () => ({
    withRight: (...args: unknown[]) => mockWithRight(...args),
    getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));
jest.mock('@/lib/discord', () => ({
    sendTaskAdminAlert: jest.fn(),
    sendPollDecisionsBatchStartedAlert: jest.fn(),
    sendPollDecisionsBatchCompletedAlert: jest.fn(),
}));
jest.mock('@/lib/tasks/registry', () => ({ taskHandlers: {}, taskTerminalHooks: {} }));
// The poll callback sends the documents that are ready; these tests read the poll request only.
jest.mock('@/lib/documents/automatic', () => ({ sendReadyDocuments: jest.fn() }));
jest.mock('@/lib/tasks/tasks', () => ({ startTask: (...args: unknown[]) => mockStartTask(...args) }));
jest.mock('@/lib/db/people', () => ({ getPeopleForMeeting: (...args: unknown[]) => mockGetPeopleForMeeting(...args) }));

import { pollDecisionsForMeeting, requestPollDecisions } from '@/lib/tasks/pollDecisions';
import { BadRequestError, NotFoundError } from '@/lib/api/errors';
import type { PollDecisionsRequest } from '@/lib/apiTypes';
import { dayBounds } from '@/lib/dates/dayBounds';
import type { DecisionConventions } from '@/lib/decisionConventions';

const CITY_ID = 'city-1';
const MEETING_ID = 'meeting-1';

type SubjectRow = {
    id: string;
    name: string;
    agendaItemTitle: string | null;
    agendaItemIndex: number | null;
    nonAgendaReason: string | null;
};

function meetingWith(subjects: SubjectRow[], decisionConventions: unknown = null) {
    return {
        id: MEETING_ID,
        cityId: CITY_ID,
        dateTime: new Date('2026-03-04T18:00:00Z'),
        scheduleStatus: 'scheduled',
        kind: 'ordinary',
        continuationOf: null,
        city: { diavgeiaUid: 'uid-1', timezone: 'Europe/Athens' },
        administrativeBody: { id: 'body-1', name: 'Δημοτικό Συμβούλιο', diavgeiaUnitIds: [], decisionConventions },
        subjects: subjects.map(s => ({ ...s, discussedIn: null, decision: null })),
    };
}

/** The `subjects` array of the request body handed to startTask. */
async function requestSubjects(subjects: SubjectRow[]) {
    mockCouncilMeetingFindUnique.mockResolvedValue(meetingWith(subjects));
    await pollDecisionsForMeeting(CITY_ID, MEETING_ID);
    expect(mockStartTask).toHaveBeenCalledTimes(1);
    const [taskType, body] = mockStartTask.mock.calls[0];
    expect(taskType).toBe('pollDecisions');
    return (body as { subjects: Array<Record<string, unknown>> }).subjects;
}

describe('pollDecisionsForMeeting — subject text sent to the matcher', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockUtteranceGroupBy.mockResolvedValue([]);
        mockDecisionFindMany.mockResolvedValue([]);
        mockDecisionCandidateFindMany.mockResolvedValue([]);
        mockStartTask.mockResolvedValue({ id: 'task-1' });
        mockGetPeopleForMeeting.mockResolvedValue([]);
    });

    it('sends the verbatim agenda title when the subject has one', async () => {
        const sent = await requestSubjects([{
            id: 's1',
            name: 'Αποζημίωση ακινήτου Κόκκινο Μετόχι',
            agendaItemTitle: 'ΕΓΚΡΙΣΗ ΕΝΑΡΞΗΣ ΔΙΑΔΙΚΑΣΙΩΝ ΠΛΗΡΩΜΗΣ ΑΠΟΖΗΜΙΩΣΗΣ ΑΚΙΝΗΤΟΥ',
            agendaItemIndex: 1,
            nonAgendaReason: null,
        }]);

        expect(sent).toHaveLength(1);
        expect(sent[0].name).toBe('ΕΓΚΡΙΣΗ ΕΝΑΡΞΗΣ ΔΙΑΔΙΚΑΣΙΩΝ ΠΛΗΡΩΜΗΣ ΑΠΟΖΗΜΙΩΣΗΣ ΑΚΙΝΗΤΟΥ');
    });

    it('sends the number the office entered for a subject that has no document yet, and not for a linked one', async () => {
        const item = (id: string, agendaItemIndex: number) => ({ id, name: id, agendaItemTitle: null, agendaItemIndex, nonAgendaReason: null, discussedIn: null });
        const meeting = meetingWith([]);
        mockCouncilMeetingFindUnique.mockResolvedValue({
            ...meeting,
            subjects: [
                { ...item('entered', 1), decision: { ada: null, title: null, pdfUrl: null, extraction: null, extractorVersion: null, decisionNumber: '241/2026', enteredByOffice: true } },
                { ...item('linked', 2), decision: { ada: 'ΑΔΑ-2', title: 'Τίτλος', pdfUrl: 'https://example.test/2.pdf', extraction: null, extractorVersion: null, decisionNumber: '242/2026', enteredByOffice: true } },
                { ...item('empty', 3), decision: null },
            ],
        });
        await pollDecisionsForMeeting(CITY_ID, MEETING_ID);
        const sent = (mockStartTask.mock.calls[0][1] as Omit<PollDecisionsRequest, 'callbackUrl'>).subjects;
        expect(sent.map(s => [s.subjectId, s.enteredDecisionNumber ?? null, !!s.existingDecision])).toEqual([
            ['entered', '241/2026', false], ['linked', null, true], ['empty', null, false],
        ]);
    });

    it('falls back to the summary name for a subject with no title', async () => {
        const sent = await requestSubjects([{
            id: 's1',
            name: 'Αποζημίωση ακινήτου Κόκκινο Μετόχι',
            agendaItemTitle: null,
            agendaItemIndex: 1,
            nonAgendaReason: null,
        }]);

        expect(sent[0].name).toBe('Αποζημίωση ακινήτου Κόκκινο Μετόχι');
    });

    it('lists the people of the meeting date, not of today', async () => {
        await requestSubjects([{ id: 's1', name: 'Θέμα', agendaItemTitle: null, agendaItemIndex: 1, nonAgendaReason: null }]);
        expect(mockGetPeopleForMeeting).toHaveBeenCalledWith(CITY_ID, 'body-1', new Date('2026-03-04T18:00:00Z'));
    });

    it('chooses per subject, and never sends the description field', async () => {
        const sent = await requestSubjects([
            { id: 's1', name: 'Summary one', agendaItemTitle: 'ΤΙΤΛΟΣ ΕΝΑ', agendaItemIndex: 1, nonAgendaReason: null },
            { id: 's2', name: 'Summary two', agendaItemTitle: null, agendaItemIndex: 2, nonAgendaReason: null },
        ]);

        expect(sent.map(s => s.name)).toEqual(['ΤΙΤΛΟΣ ΕΝΑ', 'Summary two']);
        expect(sent.map(s => s.subjectId)).toEqual(['s1', 's2']);
        for (const s of sent) {
            expect(s).not.toHaveProperty('description');
        }
    });
});

const CONVENTIONS: DecisionConventions = {
    version: 1,
    rollCallLayout: 'present_and_absent',
    presentListMeaning: 'opening',
    attendanceChangeAnchors: ['agenda_item'],
    statesPerDecisionAttendance: false,
    statesPerVoteAbsence: false,
    usesSubstitutes: false,
    namedVoters: 'dissenters_only',
    mayorStatedSeparately: false,
    provenance: { source: 'manual' },
};

const SUBJECT: SubjectRow = { id: 's1', name: 'Θέμα', agendaItemTitle: null, agendaItemIndex: 1, nonAgendaReason: null };

/** The request body handed to startTask for a meeting of a body with the given record. */
async function requestFor(decisionConventions: unknown, options?: { forceExtract?: boolean }) {
    mockCouncilMeetingFindUnique.mockResolvedValue(meetingWith([SUBJECT], decisionConventions));
    await pollDecisionsForMeeting(CITY_ID, MEETING_ID, options);
    expect(mockStartTask).toHaveBeenCalledTimes(1);
    return mockStartTask.mock.calls[0][1] as Omit<PollDecisionsRequest, 'callbackUrl'>;
}

/**
 * A body with no conventions record gets no extraction: the poll only links its
 * decisions. A page read without the hints would keep that reading.
 */
describe('pollDecisionsForMeeting — extraction waits for a conventions record', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockUtteranceGroupBy.mockResolvedValue([]);
        mockDecisionFindMany.mockResolvedValue([]);
        mockDecisionCandidateFindMany.mockResolvedValue([]);
        mockStartTask.mockResolvedValue({ id: 'task-1' });
        mockGetPeopleForMeeting.mockResolvedValue([]);
    });

    it('asks for no extraction when the body has no record', async () => {
        const body = await requestFor(null);
        expect(body.extract).toBe(false);
        expect(body.conventionsText).toBeUndefined();
    });

    it('asks for no extraction when the stored record does not parse', async () => {
        const body = await requestFor({ version: 1, rollCallLayout: 'present_and_absent' });
        expect(body.extract).toBe(false);
    });

    it('asks for no extraction on a forced poll either', async () => {
        const body = await requestFor(null, { forceExtract: true });
        expect(body.extract).toBe(false);
    });

    it('asks for extraction, with the hints, when the body has a record', async () => {
        const body = await requestFor(CONVENTIONS);
        expect(body.extract).toBe(true);
        expect(body.conventionsText).toEqual(expect.any(String));
    });

    it('reads a page it linked without extraction on the first poll after the record exists', async () => {
        // What a gated poll left behind: the decision is linked, with no reading.
        const linked = { ...SUBJECT, discussedIn: null, decision: { ada: 'ΑΔΑ-1', title: 'Απόφαση', pdfUrl: 'https://diavgeia.gov.gr/doc/ΑΔΑ-1', extraction: null, extractorVersion: null } };
        mockCouncilMeetingFindUnique.mockResolvedValue({ ...meetingWith([], CONVENTIONS), subjects: [linked] });
        await pollDecisionsForMeeting(CITY_ID, MEETING_ID);
        const body = mockStartTask.mock.calls[0][1] as Omit<PollDecisionsRequest, 'callbackUrl'>;
        expect(body.extract).toBe(true);
        expect(body.subjects[0].existingDecision).toMatchObject({ ada: 'ΑΔΑ-1', needsExtraction: true });
    });

    it('asks for extraction for a record nobody has confirmed yet', async () => {
        const body = await requestFor({ ...CONVENTIONS, provenance: { source: 'profile', profiledAt: '2026-09-13', documentsSampled: 38 } });
        expect(body.extract).toBe(true);
    });
});

describe('pollDecisionsForMeeting — stored candidates sent to the task', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockUtteranceGroupBy.mockResolvedValue([]);
        mockDecisionFindMany.mockResolvedValue([]);
        mockStartTask.mockResolvedValue({ id: 'task-1' });
        mockGetPeopleForMeeting.mockResolvedValue([]);
        mockCouncilMeetingFindUnique.mockResolvedValue(meetingWith([
            { id: 's1', name: 'Θέμα', agendaItemTitle: null, agendaItemIndex: 1, nonAgendaReason: null },
        ]));
    });

    const row = (ada: string, over: Record<string, unknown> = {}) => ({
        ada, meetingDate: new Date('2026-03-04T00:00:00Z'), readStatus: 'ok',
        councilMeetingId: null, decisionId: null, dismissedAt: null, ...over,
    });

    async function knownDecisions() {
        await pollDecisionsForMeeting(CITY_ID, MEETING_ID);
        return (mockStartTask.mock.calls[0][1] as Omit<PollDecisionsRequest, 'callbackUrl'>).knownDecisions;
    }

    it('asks for the window and for the meeting\'s own open candidates', async () => {
        mockDecisionCandidateFindMany.mockResolvedValue([]);
        await knownDecisions();
        const where = mockDecisionCandidateFindMany.mock.calls[0][0].where;
        expect(where.cityId).toBe(CITY_ID);
        expect(where.OR).toEqual(expect.arrayContaining([
            expect.objectContaining({ publishDate: expect.any(Object) }),
            { councilMeetingId: MEETING_ID, decisionId: null, dismissedAt: null },
        ]));
    });

    it('reads the window days in the city\'s zone', async () => {
        mockDecisionCandidateFindMany.mockResolvedValue([]);
        await pollDecisionsForMeeting(CITY_ID, MEETING_ID);
        const { window } = mockStartTask.mock.calls[0][1] as Omit<PollDecisionsRequest, 'callbackUrl'>;
        const where = mockDecisionCandidateFindMany.mock.calls[0][0].where;
        // The meeting is at 20:00 Athens time on 4 March, so the window starts
        // at local midnight of that day, 22:00Z on the 3rd.
        if (!window) throw new Error('the request has no window');
        expect(window.fromDate).toBe('2026-03-04');
        expect(where.OR[0].publishDate).toEqual({
            gte: new Date('2026-03-03T22:00:00.000Z'),
            lte: dayBounds(window.toDate, 'Europe/Athens').end,
        });
    });

    it('sends the decision number that a known document states', async () => {
        mockDecisionCandidateFindMany.mockResolvedValue([row('ΑΔΑ-OPEN', { councilMeetingId: MEETING_ID, decisionNumber: '241/2026' })]);
        expect(await knownDecisions()).toEqual([{ ada: 'ΑΔΑ-OPEN', meetingDate: '2026-03-04', readStatus: 'ok', own: true, decisionNumber: '241/2026' }]);
    });

    it('marks only an open candidate of this meeting as own', async () => {
        mockDecisionCandidateFindMany.mockResolvedValue([
            row('ΑΔΑ-OPEN', { councilMeetingId: MEETING_ID }),
            row('ΑΔΑ-LINKED', { councilMeetingId: MEETING_ID, decisionId: 'dec-1' }),
            row('ΑΔΑ-DISMISSED', { councilMeetingId: MEETING_ID, dismissedAt: new Date() }),
            row('ΑΔΑ-OTHER', { councilMeetingId: 'meeting-2' }),
        ]);
        const known = await knownDecisions();
        expect(known).toEqual([
            { ada: 'ΑΔΑ-OPEN', meetingDate: '2026-03-04', readStatus: 'ok', own: true },
            { ada: 'ΑΔΑ-LINKED', meetingDate: '2026-03-04', readStatus: 'ok' },
            { ada: 'ΑΔΑ-DISMISSED', meetingDate: '2026-03-04', readStatus: 'ok' },
            { ada: 'ΑΔΑ-OTHER', meetingDate: '2026-03-04', readStatus: 'ok' },
        ]);
    });
});

describe('requestPollDecisions — forced re-extraction', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockStartTask.mockResolvedValue({ id: 'task-1' });
        mockTaskStatusFindMany.mockResolvedValue([]);
        mockCouncilMeetingFindUnique.mockResolvedValue(meetingWith([SUBJECT], CONVENTIONS));
    });

    // The poll is the records keeper's. The forced re-extraction is the city admin's.
    it('starts the forced poll for a city admin who is not a superadmin', async () => {
        mockGetCurrentUser.mockResolvedValue({ id: 'u1', isSuperAdmin: false });

        await expect(requestPollDecisions(CITY_ID, MEETING_ID, { forceExtract: true }))
            .resolves.toEqual({ status: 'started', taskId: 'task-1' });
        expect(mockWithRight).toHaveBeenCalledWith('records.edit', { cityId: CITY_ID, councilMeetingId: MEETING_ID });
        expect(mockWithRight).toHaveBeenCalledWith('admin', { cityId: CITY_ID });
        expect(mockStartTask.mock.calls[0][1]).toMatchObject({ forceExtract: true });
    });

    it('starts the forced poll for a superadmin', async () => {
        mockGetCurrentUser.mockResolvedValue({ id: 'u1', isSuperAdmin: true });

        await expect(requestPollDecisions(CITY_ID, MEETING_ID, { forceExtract: true }))
            .resolves.toEqual({ status: 'started', taskId: 'task-1' });
        expect(mockStartTask.mock.calls[0][1]).toMatchObject({ forceExtract: true });
    });
});

// start_task shows the assistant the message of an ApiError only: any other
// error is an internal error. The 400 for a meeting with no subject to poll
// is in tests/integration/poll-decisions-lookups.test.ts.
describe('pollDecisionsForMeeting — the HTTP status of a refusal', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('answers a meeting that does not exist with 404', async () => {
        mockCouncilMeetingFindUnique.mockResolvedValue(null);
        await expect(pollDecisionsForMeeting(CITY_ID, MEETING_ID)).rejects.toThrow(NotFoundError);
    });

    it.each([
        ['a meeting that did not take place', { scheduleStatus: 'postponed' }],
        ['a meeting that takes no decisions', { kind: 'accountability' }],
        ['a municipality with no Diavgeia id', { city: { diavgeiaUid: null, timezone: 'Europe/Athens' } }],
    ])('answers %s with 400', async (_what, override) => {
        mockCouncilMeetingFindUnique.mockResolvedValue({ ...meetingWith([SUBJECT], CONVENTIONS), ...override });
        await expect(pollDecisionsForMeeting(CITY_ID, MEETING_ID)).rejects.toThrow(BadRequestError);
        expect(mockStartTask).not.toHaveBeenCalled();
    });
});
