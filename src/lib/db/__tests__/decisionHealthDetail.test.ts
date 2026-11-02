/**
 * getCityDecisionDetail's worklist with no database: prisma and the conflict
 * query are mocked, and fetchDecisionFacts returns fabricated facts. The rest
 * is the production path: deriveMeetingDocuments, deriveMeetingRows, the
 * meetingHasWork filter and the sort.
 */
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: {} }));
// decisionHealth reads the realm's base URL, and that module reads the environment.
jest.mock('@/lib/utils/realmBaseUrl', () => ({ realmBaseUrl: () => 'https://opencouncil.gr' }));
jest.mock('@/lib/db/decisionCandidates', () => ({ getConflictingCandidates: jest.fn() }));
jest.mock('@/lib/db/decisionHealth', () => ({
    ...jest.requireActual('@/lib/db/decisionHealth'),
    fetchDecisionFacts: jest.fn(),
}));

import { getCityDecisionDetail } from '@/lib/db/decisionHealthDetail';
import { fetchDecisionFacts, type DecisionFacts, type CandidateFacts } from '@/lib/db/decisionHealth';
import { getConflictingCandidates, type CandidateConflict } from '@/lib/db/decisionCandidates';
import { DOCS_PER_MEETING_CAP, MEETING_ROW_CAP, meetingKey } from '@/lib/db/decisionHealthDerive';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

type M = DecisionFacts['meetings'][number];
const meeting = (id: string, daysAgo: number, subjects: M['subjects'], kind: M['kind'] = null): M => ({
    id, cityId: 'c', administrativeBodyId: 'b', name: `Meeting ${id}`, name_en: null, sessionNumber: null, urgent: false,
    kind, continuationOf: null, scheduleStatus: 'scheduled', dateTime: ago(daysAgo),
    localDate: ago(daysAgo).toISOString().slice(0, 10), subjects, administrativeBody: { tier: 'primary' },
});

const candidate = (id: string, councilMeetingId: string | null, over: Partial<CandidateFacts> = {}): CandidateFacts => ({
    id, cityId: 'c', councilMeetingId, subjectId: null, decisionId: null, dismissedAt: null,
    readStatus: 'ok', meetingDate: null, publishDate: null, ada: `A-${id}`, decisionNumber: null, title: null, pdfUrl: 'p',
    ...over,
});

const facts = (
    meetings: M[], candidates: CandidateFacts[] = [], failed: string[] = [],
    heldAdas: Array<[string, DecisionFacts['subjectByHeldAda'] extends Map<string, infer H> ? H : never]> = [],
): DecisionFacts => ({
    cities: [], meetings, candidates,
    linkedSubjectNameKeys: new Set(), subjectByHeldAda: new Map(heldAdas),
    // A linked subject of these fixtures has a reading, unless a test takes it away.
    readSubjectIds: new Set(meetings.flatMap(m => m.subjects.filter(sub => sub.linked).map(sub => sub.id))),
    latestPollByMeeting: new Map(failed.map(id => [meetingKey('c', id),
        { cityId: 'c', councilMeetingId: id, status: 'failed', createdAt: new Date() }])),
    succeededPollMeetings: new Set(), lastPollAtByCity: new Map(),
});

const unlinked = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}`, linked: false }));
const linked = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `l${i}`, name: `L${i}`, linked: true }));

beforeEach(() => {
    (getConflictingCandidates as jest.Mock).mockResolvedValue([]);
});

const load = async (f: DecisionFacts) => {
    (fetchDecisionFacts as jest.Mock).mockResolvedValue(f);
    return getCityDecisionDetail('c');
};

describe('the city worklist', () => {
    test('holds every meeting with work: the page caps what it renders, never the data', async () => {
        // notProcessed (no read candidate) is our gap: every mature meeting qualifies.
        const many = Array.from({ length: MEETING_ROW_CAP + 7 }, (_, i) => meeting(`m${i}`, 40 + i, unlinked(1)));
        const d = await load(facts(many));
        expect(d.meetings).toHaveLength(MEETING_ROW_CAP + 7);
    });

    test('a fully linked meeting with no queue is not in the list', async () => {
        const d = await load(facts([meeting('done', 40, linked(3))]));
        expect(d.meetings).toEqual([]);
    });

    test('a fully linked meeting with a decision that has no reading is in the list', async () => {
        const d = await load({ ...facts([meeting('unread', 40, linked(3))]), readSubjectIds: new Set(['l0', 'l1']) });
        expect(d.meetings.map(m => m.id)).toEqual(['unread']);
        expect(d.meetings[0].coverage).toMatchObject({ linkedSubjects: 3, contentLinks: 2 });
    });

    test('a fresh meeting has no coverage and is listed only for its queue', async () => {
        const d = await load(facts(
            [meeting('fresh', 5, unlinked(3)), meeting('freshIdle', 5, unlinked(3))],
            [candidate('u1', 'fresh')],
        ));
        expect(d.meetings.map(m => m.id)).toEqual(['fresh']);
        expect(d.meetings[0].coverage).toBe('tooFresh');
        expect(d.meetings[0].unplaced).toBe(1);
    });

    test('an unread document waits like a read one, as on the meeting page', async () => {
        const d = await load(facts([meeting('m', 5, [])], [candidate('u1', 'm', { readStatus: 'unread' })]));
        expect(d.meetings.map(m => [m.id, m.unplaced])).toEqual([['m', 1]]);
    });

    test('a document that proposes itself on a pending subject still counts as unplaced', async () => {
        // The meeting page shows it on the subject's row; it is still work for a person.
        const d = await load(facts([meeting('m', 40, unlinked(1))], [candidate('p', 'm', { subjectId: 's0' })]));
        expect([d.meetings[0].unplaced, d.meetings[0].conflicts]).toEqual([1, 0]);
    });

    test('a holder that is the document\u2019s own suggested subject is a stale claim, not a conflict', async () => {
        const holder = (subjectId: string) => ({ subjectId, subjectName: 'S', cityId: 'c', councilMeetingId: 'm' });
        const d = await load(facts(
            [meeting('m', 40, [{ id: 's0', name: 'S0', linked: true }, { id: 's1', name: 'S1', linked: false }])],
            [candidate('stale', 'm', { subjectId: 's0' }), candidate('real', 'm', { subjectId: 's1' })],
            [],
            [['A-stale', holder('s0')], ['A-real', holder('s9')]],
        ));
        expect([d.meetings[0].conflicts, d.meetings[0].unplaced]).toEqual([1, 1]);
        expect(d.meetings[0].conflictDocuments.map(cf => cf.document.id)).toEqual(['real']);
    });

    test('+N counts only documents that suggest no subject, and shows on a meeting with no eligible subject', async () => {
        const d = await load(facts([
            meeting('gap', 40, [{ id: 's0', name: 'S0', linked: true }, { id: 's1', name: 'S1', linked: false }]),
            meeting('none', 40, []),
        ], [
            candidate('a', 'gap'), candidate('b', 'gap'), candidate('c', 'gap', { subjectId: 'before-agenda' }),
            candidate('d', 'none'), candidate('e', 'none'),
        ]));
        const byId = Object.fromEntries(d.meetings.map(m => [m.id, m]));
        // 2 documents with no subject against 1 subject without a decision; the
        // document that names an item outside the eligible subjects does not count.
        expect([byId.gap.unplaced, byId.gap.surplus]).toEqual([3, 1]);
        expect([byId.none.coverage, byId.none.surplus]).toEqual(['noSubjects', 2]);
    });

    test('+N counts only read documents: an unread document says nothing about the agenda yet', async () => {
        const docs = (readStatus: string) => Array.from({ length: 5 }, (_, i) => candidate(`d${i}`, 'm', { readStatus }));
        const [unread] = (await load(facts([meeting('m', 40, unlinked(3))], docs('unread')))).meetings;
        expect([unread.unplaced, unread.surplus]).toEqual([5, 0]);
        const [read] = (await load(facts([meeting('m', 40, unlinked(3))], docs('ok')))).meetings;
        expect([read.unplaced, read.surplus]).toEqual([5, 2]);
    });

    test('+N has no age condition: a fresh meeting compares its read documents with its own subjects', async () => {
        const docs = (readStatus: string) => Array.from({ length: 6 }, (_, i) => candidate(`d${i}`, 'm', { readStatus }));
        const [read] = (await load(facts([meeting('m', 5, unlinked(1))], docs('ok')))).meetings;
        expect([read.coverage, read.unplaced, read.surplus]).toEqual(['tooFresh', 6, 5]);
        const [unread] = (await load(facts([meeting('m', 5, unlinked(1))], docs('unread')))).meetings;
        expect([unread.coverage, unread.unplaced, unread.surplus]).toEqual(['tooFresh', 6, 0]);
    });

    test('+N stays 0 on a meeting that is not counted, at any age', async () => {
        const docs = Array.from({ length: 3 }, (_, i) => candidate(`d${i}`, 'lg'));
        for (const daysAgo of [5, 40]) {
            const [lg] = (await load(facts([meeting('lg', daysAgo, unlinked(2), 'accountability')], docs))).meetings;
            expect([lg.coverage, lg.unplaced, lg.surplus]).toEqual(['notCounted', 3, 0]);
        }
    });

    test('a read document filed to a meeting that no longer exists is a decision without a meeting', async () => {
        const d = await load(facts([meeting('m', 40, linked(1))], [
            candidate('gone', 'deleted-meeting', { meetingDate: new Date('2025-01-10T00:00:00Z') }),
        ]));
        expect(d.meetings).toEqual([]);
        expect(d.missingSessions.flatMap(g => g.documents.map(x => x.ada))).toEqual(['A-gone']);
    });

    test('a dismissed or linked document filed to a meeting that no longer exists is not a decision without a meeting', async () => {
        const meetingDate = new Date('2025-01-10T00:00:00Z');
        const d = await load(facts([meeting('m', 40, linked(1))], [
            candidate('waiting', 'deleted-meeting', { meetingDate }),
            candidate('dismissed', 'deleted-meeting', { meetingDate, dismissedAt: new Date('2025-02-01T00:00:00Z') }),
            candidate('linked', 'deleted-meeting', { meetingDate, decisionId: 'd1' }),
        ]));
        expect(d.missingSessions.flatMap(g => g.documents.map(x => x.ada))).toEqual(['A-waiting']);
    });

    test('a Λογοδοσία meeting is listed for its documents only, and never measured', async () => {
        const d = await load(facts([
            meeting('lg', 40, unlinked(2), 'accountability'),
            meeting('lgIdle', 40, unlinked(2), 'accountability'),
        ], [candidate('u1', 'lg')]));
        expect(d.meetings.map(m => [m.id, m.coverage, m.unplaced])).toEqual([['lg', 'notCounted', 1]]);
    });

    test('a failed latest poll lists the meeting, ranked ahead of queue and gap', async () => {
        const d = await load(facts([
            meeting('gap', 40, unlinked(5)),
            meeting('failed', 10, linked(1)),
        ], [], ['failed']));
        expect(d.meetings.map(m => [m.id, m.pollFailed])).toEqual([['failed', true], ['gap', false]]);
    });

    test('a failed meeting stays inside the rendered cap when more meetings than the cap hold our gap', async () => {
        const gaps = Array.from({ length: MEETING_ROW_CAP + 1 }, (_, i) => meeting(`gap${i}`, 40 + i, unlinked(1)));
        const d = await load(facts([...gaps, meeting('failed', 10, linked(1))], [], ['failed']));
        expect(d.meetings).toHaveLength(MEETING_ROW_CAP + 2);
        expect(d.meetings.findIndex(m => m.id === 'failed') + 1).toBe(1);
    });

    test('a row lists at most DOCS_PER_MEETING_CAP documents and counts them all', async () => {
        const docs = Array.from({ length: DOCS_PER_MEETING_CAP + 3 }, (_, i) => candidate(`u${i}`, 'm'));
        const d = await load(facts([meeting('m', 40, [])], docs));
        expect(d.meetings[0].unplaced).toBe(DOCS_PER_MEETING_CAP + 3);
        expect(d.meetings[0].unplacedDocuments).toHaveLength(DOCS_PER_MEETING_CAP);
    });
});

describe('the claims of the conflict query', () => {
    const holder = { subjectId: 'h', subjectName: 'H', cityId: 'c', councilMeetingId: 'm' };
    const claim = (candidateId: string, claimingMeetingId: string): CandidateConflict => ({
        candidateId, ada: `A-${candidateId}`,
        claimingSubject: { id: 's0', name: 'S0', cityId: 'c', councilMeetingId: claimingMeetingId, sessionDate: '2025-01-01' },
        existingDecision: { title: null, pdfUrl: 'p', currentSubject: { id: 'h', name: 'H', cityId: 'c', councilMeetingId: 'm' } },
    });

    test('a claim on a waiting document is the conflict that the routing found: counted once, and resolvable', async () => {
        (getConflictingCandidates as jest.Mock).mockResolvedValue([claim('w', 'm')]);
        const d = await load(facts(
            [meeting('m', 40, [{ id: 'h', name: 'H', linked: true }, { id: 's0', name: 'S0', linked: false }])],
            [candidate('w', 'm', { subjectId: 's0' })], [], [['A-w', holder]],
        ));
        expect([d.meetings[0].conflicts, d.meetings[0].unplaced]).toEqual([1, 0]);
        expect(d.meetings[0].conflictDocuments.map(cf => [cf.document.id, cf.holder.subjectId, cf.claim?.candidateId]))
            .toEqual([['w', 'h', 'w']]);
    });

    test('a claim on an assigned document is a conflict of the claimant\u2019s meeting, not of the holder\u2019s', async () => {
        (getConflictingCandidates as jest.Mock).mockResolvedValue([claim('x', 'm2')]);
        const d = await load(facts(
            [meeting('m', 40, [{ id: 'h', name: 'H', linked: true }]), meeting('m2', 40, [{ id: 's0', name: 'S0', linked: false }])],
            [candidate('x', 'm', { subjectId: 's0', decisionId: 'd-h' })],
        ));
        expect(d.meetings.map(m => [m.id, m.conflicts, m.unplaced])).toEqual([['m2', 1, 0]]);
        expect(d.meetings[0].conflictDocuments.map(cf => [cf.document.id, cf.holder.subjectId, cf.claim?.candidateId]))
            .toEqual([['x', 'h', 'x']]);
    });
});
