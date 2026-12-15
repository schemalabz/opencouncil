import {
    accumulateMeeting, bandCauses, bodyKey, classifyUnmatchedSubject, collectMeetingCandidateStats,
    compareBodyRows, compareDecisionNumbers, compareMeetingWork, coverageBands, declaredCalendarDate,
    emptyCoverage, meetingHasWork, meetingQueueSize, sumCoverage,
    isMeasurable, MATURITY_DAYS, meetingKey, nearestMeetingGapDays, recentCoverage,
    RECENT_SESSIONS, subjectNameKey,
} from '../decisionHealthDerive';
import type { CoverageMeasures, MeasuredMeeting, MeetingWork } from '../decisionHealthDerive';

describe('classifyUnmatchedSubject', () => {
    const subject = { cityId: 'city1', councilMeetingId: 'm1', name: 'Θέμα Α' };
    const stats = (hasRead: boolean, hasOpen: boolean) =>
        ({ hasReadCandidate: hasRead, hasOpenSessionCandidate: hasOpen });

    test('a linked identically named sibling wins over every other cause', () => {
        const twins = new Set([subjectNameKey('city1', 'm1', 'Θέμα Α')]);
        expect(classifyUnmatchedSubject(subject, twins, stats(true, true))).toBe('duplicateSubject');
    });

    test('twin keys are meeting-scoped: the same name elsewhere is no duplicate', () => {
        const twins = new Set([subjectNameKey('city1', 'm2', 'Θέμα Α')]);
        expect(classifyUnmatchedSubject(subject, twins, stats(false, false))).toBe('notProcessed');
    });

    test('no read candidate on the meeting means the pipeline has not processed it', () => {
        expect(classifyUnmatchedSubject(subject, new Set(), stats(false, false))).toBe('notProcessed');
        expect(classifyUnmatchedSubject(subject, new Set(), undefined)).toBe('notProcessed');
    });

    test('open session candidates make the gap ours to explain', () => {
        expect(classifyUnmatchedSubject(subject, new Set(), stats(true, true))).toBe('candidatesUnmatched');
    });

    test('a processed meeting with an exhausted pool is probably unpublished', () => {
        expect(classifyUnmatchedSubject(subject, new Set(), stats(true, false))).toBe('nothingFetched');
    });
});

describe('collectMeetingCandidateStats', () => {
    const base = { cityId: 'c', councilMeetingId: 'm', decisionId: null, dismissedAt: null };

    test('unread rows neither process a meeting nor open a candidate', () => {
        const stats = collectMeetingCandidateStats([{ ...base, readStatus: 'unread' }]);
        expect(stats.get(meetingKey('c', 'm'))).toEqual(
            { hasReadCandidate: false, hasOpenSessionCandidate: false });
    });

    test('a resolved read row processes the meeting without opening work', () => {
        const stats = collectMeetingCandidateStats([
            { ...base, decisionId: 'd1', readStatus: 'ok' },
            { ...base, readStatus: 'not_a_decision' },
        ]);
        expect(stats.get(meetingKey('c', 'm'))).toEqual(
            { hasReadCandidate: true, hasOpenSessionCandidate: false });
    });

    test('an unresolved read row opens session work', () => {
        const stats = collectMeetingCandidateStats([{ ...base, readStatus: 'ok' }]);
        expect(stats.get(meetingKey('c', 'm'))).toEqual(
            { hasReadCandidate: true, hasOpenSessionCandidate: true });
    });

    test('orphan rows (no meeting) contribute to no meeting stats', () => {
        const stats = collectMeetingCandidateStats([
            { ...base, councilMeetingId: null, readStatus: 'ok' }]);
        expect(stats.size).toBe(0);
    });
});

describe('compareDecisionNumbers', () => {
    test('sorts "2" before "10": numeric on the digits, not text', () => {
        expect(['10/2026', '2/2026'].sort(compareDecisionNumbers)).toEqual(['2/2026', '10/2026']);
    });

    test('digit-less values and nulls go last, text breaks remaining ties', () => {
        expect((['β', null, '5', 'α'] as Array<string | null>).sort(compareDecisionNumbers))
            .toEqual(['5', 'α', 'β', null]);
    });

    test('equal numeric keys fall back to the raw text', () => {
        expect(['7β', '7α'].sort(compareDecisionNumbers)).toEqual(['7α', '7β']);
    });
});

describe('nearestMeetingGapDays', () => {
    test('finds the smallest absolute gap in whole days', () => {
        expect(nearestMeetingGapDays('2026-05-10', ['2026-05-01', '2026-05-12'])).toBe(2);
        expect(nearestMeetingGapDays('2026-05-10', ['2026-05-10'])).toBe(0);
    });

    test('null when the city has no meetings at all', () => {
        expect(nearestMeetingGapDays('2026-05-10', [])).toBeNull();
    });
});

describe('isMeasurable', () => {
    const now = new Date('2026-09-12T12:00:00Z');

    test('a meeting younger than MATURITY_DAYS is too early to judge', () => {
        expect(isMeasurable(new Date('2026-09-01T12:00:00Z'), now)).toBe(false);
    });

    test('the threshold is a closed bound at MATURITY_DAYS', () => {
        const boundary = new Date(now.getTime() - MATURITY_DAYS * 86_400_000);
        expect(isMeasurable(boundary, now)).toBe(true);
        expect(isMeasurable(new Date(boundary.getTime() + 1), now)).toBe(false);
    });

    test('the future never counts', () => {
        expect(isMeasurable(new Date('2026-10-01T12:00:00Z'), now)).toBe(false);
    });

    test('an old meeting always counts: coverage has no lower bound', () => {
        expect(isMeasurable(new Date('2000-01-01T00:00:00Z'), now)).toBe(true);
    });
});

describe('declaredCalendarDate', () => {
    test('reads the UTC calendar date of a midnight-UTC stored declaration', () => {
        expect(declaredCalendarDate(new Date('2026-03-15T00:00:00Z'))).toBe('2026-03-15');
    });
});

describe('accumulateMeeting', () => {
    test('an empty record holds zeros in every field and every taxonomy bucket', () => {
        expect(emptyCoverage()).toEqual({
            meetings: 0, polledMeetings: 0, eligibleSubjects: 0, linkedSubjects: 0, contentLinks: 0,
            unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0 },
        });
    });

    test('folds one meeting: counts, links, content and the cause of each unlinked subject', () => {
        const into = emptyCoverage();
        accumulateMeeting(into, {
            polled: true,
            subjects: [
                { linked: true, content: true },
                { linked: true, content: false },
                { linked: false, cause: 'nothingFetched' },
                { linked: false, cause: 'nothingFetched' },
                { linked: false, cause: 'duplicateSubject' },
            ],
        });
        expect(into).toEqual({
            meetings: 1, polledMeetings: 1, eligibleSubjects: 5, linkedSubjects: 2, contentLinks: 1,
            unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: 0, nothingFetched: 2, duplicateSubject: 1 },
        });
    });

    test('the same measured meeting folds identically into two records', () => {
        const meeting = {
            polled: false,
            subjects: [{ linked: false as const, cause: 'notProcessed' as const }],
        };
        const city = emptyCoverage();
        const body = emptyCoverage();
        accumulateMeeting(city, meeting);
        accumulateMeeting(body, meeting);
        expect(body).toEqual(city);
        expect(city.polledMeetings).toBe(0);
        expect(city.unmatchedTaxonomy.notProcessed).toBe(1);
    });
});

describe('bodyKey', () => {
    test('the no-body bucket has its own key per city', () => {
        expect(bodyKey('c1', null)).not.toBe(bodyKey('c1', 'b1'));
        expect(bodyKey('c1', null)).not.toBe(bodyKey('c2', null));
        expect(bodyKey('c1', 'b1')).toBe(bodyKey('c1', 'b1'));
    });
});

describe('compareBodyRows', () => {
    const row = (type: 'council' | 'committee' | 'community', name: string) => ({ body: { type, name } });

    test('orders by type: council, committee, community; then by Greek name', () => {
        const rows = [
            row('community', '5η Κοινότητα'), row('committee', 'Δημοτική Επιτροπή'),
            row('council', 'Δημοτικό Συμβούλιο'), row('community', '1η Κοινότητα'),
        ];
        expect([...rows].sort(compareBodyRows).map(r => r.body.name)).toEqual([
            'Δημοτικό Συμβούλιο', 'Δημοτική Επιτροπή', '1η Κοινότητα', '5η Κοινότητα',
        ]);
    });

    test('the no-body row sorts last', () => {
        const rows = [{ body: null }, row('community', 'Κ')];
        expect([...rows].sort(compareBodyRows).map(r => r.body?.name ?? null)).toEqual(['Κ', null]);
    });
});

describe('coverageBands', () => {
    const measures = (over: Partial<CoverageMeasures['unmatchedTaxonomy']>, linked: number, content: number) => ({
        meetings: 1, polledMeetings: 1,
        eligibleSubjects: linked + Object.values({ notProcessed: 0, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0, ...over })
            .reduce((a, b) => a + b, 0),
        linkedSubjects: linked, contentLinks: content,
        unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0, ...over },
    });

    test('the three fixable causes make one band, the unpublished one another', () => {
        const c = measures({ notProcessed: 1, candidatesUnmatched: 2, duplicateSubject: 1, nothingFetched: 4 }, 6, 4);
        expect(coverageBands(c)).toEqual({ read: 4, unread: 2, ourGap: 4, theirGap: 4 });
    });

    test('the bands always sum to eligibleSubjects', () => {
        for (const c of [
            measures({}, 0, 0),
            measures({ nothingFetched: 3 }, 0, 0),
            measures({ notProcessed: 2, candidatesUnmatched: 1, nothingFetched: 5, duplicateSubject: 3 }, 9, 7),
        ]) {
            const b = coverageBands(c);
            expect(b.read + b.unread + b.ourGap + b.theirGap).toBe(c.eligibleSubjects);
        }
    });

    test('a fully read scope leaves both gaps empty', () => {
        expect(coverageBands(measures({}, 5, 5))).toEqual({ read: 5, unread: 0, ourGap: 0, theirGap: 0 });
    });

    test('the causes of each gap band sum to the band, so the tooltip that lists them adds up', () => {
        const c = measures({ notProcessed: 2, candidatesUnmatched: 1, nothingFetched: 4, duplicateSubject: 3 }, 10, 8);
        const b = coverageBands(c);
        expect(bandCauses('ourGap')).toEqual(expect.arrayContaining(['notProcessed', 'candidatesUnmatched', 'duplicateSubject']));
        expect(bandCauses('theirGap')).toEqual(['nothingFetched']);
        for (const band of ['ourGap', 'theirGap'] as const) {
            expect(bandCauses(band).reduce((sum, cause) => sum + c.unmatchedTaxonomy[cause], 0)).toBe(b[band]);
        }
        expect(bandCauses('read')).toEqual([]);
        expect(bandCauses('unread')).toEqual([]);
    });
});

describe('recentCoverage', () => {
    const session = (linked: number, total: number): MeasuredMeeting => ({
        polled: true,
        subjects: Array.from({ length: total }, (_, i) => i < linked
            ? ({ linked: true, content: true } as const)
            : ({ linked: false, cause: 'nothingFetched' } as const)),
    });
    const at = (iso: string, linked: number, total: number) =>
        ({ dateTime: new Date(iso), measured: session(linked, total) });

    test('reads the newest `limit` sessions, whatever order they arrive in', () => {
        const c = recentCoverage([
            at('2026-01-01', 0, 4),
            at('2026-07-01', 3, 3),
            at('2026-06-01', 2, 2),
        ], 2);
        expect(c.meetings).toBe(2);
        expect(c.eligibleSubjects).toBe(5);
        expect(c.linkedSubjects).toBe(5);
    });

    test('an old failure cannot drag down the recent reading', () => {
        const entries = [at('2020-01-01', 0, 100), at('2026-07-01', 4, 4)];
        expect(recentCoverage(entries, 1).linkedSubjects).toBe(4);
        expect(recentCoverage(entries, 1).eligibleSubjects).toBe(4);
    });

    test('fewer sessions than the limit measures what exists', () => {
        const c = recentCoverage([at('2026-07-01', 1, 2)]);
        expect(c.meetings).toBe(1);
        expect(c.eligibleSubjects).toBe(2);
    });

    test('no sessions measures nothing', () => {
        expect(recentCoverage([]).eligibleSubjects).toBe(0);
        expect(recentCoverage([]).meetings).toBe(0);
    });

    test('the default limit is RECENT_SESSIONS', () => {
        const entries = Array.from({ length: 10 }, (_, i) =>
            at(`2026-0${(i % 9) + 1}-01`, 1, 1));
        expect(recentCoverage(entries).meetings).toBe(RECENT_SESSIONS);
    });
});

describe('meetingHasWork', () => {
    const coverage = (over: Partial<CoverageMeasures['unmatchedTaxonomy']>): CoverageMeasures => ({
        ...emptyCoverage(),
        meetings: 1, polledMeetings: 1, eligibleSubjects: 4, linkedSubjects: 1, contentLinks: 1,
        unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0, ...over },
    });
    const work = (over: Partial<MeetingWork> = {}): MeetingWork =>
        ({ coverage: 'tooFresh', unplaced: 0, conflicts: 0, pollFailed: false, ...over });

    test('an unplaced document is work the day it arrives, however fresh the meeting', () => {
        expect(meetingHasWork(work({ unplaced: 1 }))).toBe(true);
        expect(meetingHasWork(work({ conflicts: 1 }))).toBe(true);
        expect(meetingHasWork(work({ pollFailed: true }))).toBe(true);
    });

    test('a meeting too fresh to measure is not work on its gap alone', () => {
        expect(meetingHasWork(work({ coverage: 'tooFresh' }))).toBe(false);
    });

    test('a Λογοδοσία meeting is work only for its documents', () => {
        expect(meetingHasWork(work({ coverage: 'notCounted' }))).toBe(false);
        expect(meetingHasWork(work({ coverage: 'notCounted', unplaced: 1 }))).toBe(true);
    });

    test('a mature gap that is theirs is nobody\u2019s task', () => {
        expect(meetingHasWork(work({ coverage: coverage({ nothingFetched: 3 }) }))).toBe(false);
    });

    test('a mature gap that is ours is work', () => {
        expect(meetingHasWork(work({ coverage: coverage({ candidatesUnmatched: 1 }) }))).toBe(true);
        expect(meetingHasWork(work({ coverage: coverage({ notProcessed: 1 }) }))).toBe(true);
        expect(meetingHasWork(work({ coverage: coverage({ duplicateSubject: 1 }) }))).toBe(true);
    });

    test('a linked decision without a reading is work: a poll of the meeting reads it', () => {
        const unread: CoverageMeasures = { ...coverage({}), eligibleSubjects: 1, linkedSubjects: 1, contentLinks: 0 };
        expect(meetingHasWork(work({ coverage: unread }))).toBe(true);
    });

    test('a fully covered meeting with no queue is done', () => {
        expect(meetingHasWork(work({ coverage: coverage({}) }))).toBe(false);
    });

    test('the queue size counts documents only, never a failed poll', () => {
        expect(meetingQueueSize(work({ unplaced: 2, conflicts: 1, pollFailed: true }))).toBe(3);
    });
});

describe('compareMeetingWork', () => {
    const row = (sessionDate: string, over: Partial<MeetingWork> = {}): MeetingWork & { sessionDate: string } =>
        ({ sessionDate, coverage: 'tooFresh', unplaced: 0, conflicts: 0, pollFailed: false, ...over });
    const gap = (ourGap: number): CoverageMeasures => ({
        ...emptyCoverage(), eligibleSubjects: ourGap, 
        unmatchedTaxonomy: { notProcessed: ourGap, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0 },
    });

    test('queue size outranks everything else', () => {
        const heavy = row('2020-01-01', { unplaced: 5 });
        const recent = row('2026-09-01', { coverage: gap(99) });
        expect([recent, heavy].sort(compareMeetingWork)[0]).toBe(heavy);
    });

    test('our gap breaks a queue tie', () => {
        const wide = row('2020-01-01', { unplaced: 1, coverage: gap(9) });
        const narrow = row('2026-09-01', { unplaced: 1, coverage: gap(1) });
        expect([narrow, wide].sort(compareMeetingWork)[0]).toBe(wide);
    });

    test('the decisions without a reading break a tie of queue and gap', () => {
        const unread = (n: number): CoverageMeasures => ({ ...emptyCoverage(), eligibleSubjects: n, linkedSubjects: n });
        const many = row('2020-01-01', { coverage: unread(8) });
        const few = row('2026-09-01', { coverage: unread(2) });
        expect([few, many].sort(compareMeetingWork)[0]).toBe(many);
        // Our gap still outranks them.
        const gapOnly = row('2019-01-01', { coverage: gap(1) });
        expect([many, gapOnly].sort(compareMeetingWork)[0]).toBe(gapOnly);
    });

    test('the newest session breaks a full tie', () => {
        const older = row('2026-01-01', { unplaced: 1 });
        const newer = row('2026-09-01', { unplaced: 1 });
        expect([older, newer].sort(compareMeetingWork)[0]).toBe(newer);
    });

    test('a failed poll outranks everything else', () => {
        const olderFailed = row('2026-01-01', { unplaced: 1, coverage: gap(2), pollFailed: true });
        const newer = row('2026-09-01', { unplaced: 1, coverage: gap(2) });
        expect([newer, olderFailed].sort(compareMeetingWork)[0]).toBe(olderFailed);
    });

    test('a failed meeting with no documents sorts before a meeting with 5 waiting documents', () => {
        const failed = row('2020-01-01', { pollFailed: true });
        const waiting = row('2026-09-01', { unplaced: 5 });
        expect([waiting, failed].sort(compareMeetingWork)).toEqual([failed, waiting]);
    });

    test('failed meetings keep the order of queue, gap, decisions without a reading and date among themselves', () => {
        const unread = (n: number): CoverageMeasures => ({ ...emptyCoverage(), eligibleSubjects: n, linkedSubjects: n });
        const queue = row('2020-01-01', { pollFailed: true, unplaced: 2 });
        const wideGap = row('2020-01-01', { pollFailed: true, coverage: gap(9) });
        const unreadMany = row('2020-01-01', { pollFailed: true, coverage: unread(8) });
        const newest = row('2026-09-01', { pollFailed: true });
        const oldest = row('2019-01-01', { pollFailed: true });
        expect([oldest, newest, unreadMany, wideGap, queue].sort(compareMeetingWork))
            .toEqual([queue, wideGap, unreadMany, newest, oldest]);
    });
});

describe('sumCoverage', () => {
    const scope = (eligible: number, linked: number, content: number, nothingFetched: number): CoverageMeasures => ({
        meetings: 1, polledMeetings: 1, eligibleSubjects: eligible, linkedSubjects: linked, contentLinks: content,
        unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: eligible - linked - nothingFetched, nothingFetched, duplicateSubject: 0 },
    });

    test('adds every field, taxonomy included', () => {
        const total = sumCoverage([scope(4, 2, 1, 1), scope(6, 5, 5, 1)]);
        expect(total.meetings).toBe(2);
        expect(total.eligibleSubjects).toBe(10);
        expect(total.linkedSubjects).toBe(7);
        expect(total.contentLinks).toBe(6);
        expect(total.unmatchedTaxonomy.nothingFetched).toBe(2);
        expect(total.unmatchedTaxonomy.candidatesUnmatched).toBe(1);
    });

    test('the summed bands still sum to the summed denominator', () => {
        const total = sumCoverage([scope(4, 2, 1, 1), scope(6, 5, 5, 1)]);
        const b = coverageBands(total);
        expect(b.read + b.unread + b.ourGap + b.theirGap).toBe(total.eligibleSubjects);
    });

    test('no scopes sums to nothing', () => {
        expect(sumCoverage([])).toEqual(emptyCoverage());
    });
});

describe('a failed poll in the worklist', () => {
    const gap = (ourGap: number): CoverageMeasures => ({
        ...emptyCoverage(), eligibleSubjects: ourGap,
        unmatchedTaxonomy: { notProcessed: ourGap, candidatesUnmatched: 0, nothingFetched: 0, duplicateSubject: 0 },
    });
    const row = (sessionDate: string, over: Partial<MeetingWork>): MeetingWork & { sessionDate: string } =>
        ({ sessionDate, coverage: 'tooFresh', unplaced: 0, conflicts: 0, pollFailed: false, ...over });

    test('qualifies a meeting that has nothing else', () => {
        expect(meetingHasWork(row('2026-01-01', { pollFailed: true }))).toBe(true);
    });

    test('lifts a small gap above a large one', () => {
        const failedSmall = row('2026-09-01', { pollFailed: true, coverage: gap(1) });
        const largeGap = row('2026-01-01', { coverage: gap(26) });
        expect([largeGap, failedSmall].sort(compareMeetingWork)[0]).toBe(failedSmall);
    });
});
