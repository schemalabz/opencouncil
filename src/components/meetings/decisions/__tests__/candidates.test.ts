import { routeCandidates, LIKELY_MATCH_THRESHOLD, isLikelyMatch, splitWaitingSubjects, attentionCount, estimateWork, meetingDocumentQueues, meetingPageQueues, linksToRead } from '../candidates';

const candidate = (id: string, o: Partial<{ subjectId: string | null; conflict: { subjectId: string } | null }> = {}) =>
    ({ id, subjectId: null, conflict: null, ...o });

const subject = (id: string, withdrawn = false) => ({ id, withdrawn });

/** Nothing is linked yet, unless the test says otherwise. */
const nothingLinked = () => false;

describe('routeCandidates', () => {
    it('proposes a candidate on the pending subject it suggests', () => {
        const c = candidate('c1', { subjectId: 's1' });
        const { proposalBySubject, trayCandidates } = routeCandidates([c], [subject('s1')], nothingLinked);
        expect(proposalBySubject.get('s1')).toBe(c);
        expect(trayCandidates).toEqual([]);
    });

    it('trays a candidate that suggests nothing', () => {
        const c = candidate('c1');
        const { proposalBySubject, trayCandidates } = routeCandidates([c], [subject('s1')], nothingLinked);
        expect(proposalBySubject.size).toBe(0);
        expect(trayCandidates).toEqual([c]);
    });

    it('trays a candidate whose suggested subject is not on the page', () => {
        const c = candidate('c1', { subjectId: 'missing' });
        expect(routeCandidates([c], [subject('s1')], nothingLinked).trayCandidates).toEqual([c]);
    });

    it('trays a candidate suggesting a withdrawn subject, which is never pending', () => {
        const c = candidate('c1', { subjectId: 's1' });
        const { proposalBySubject, trayCandidates } = routeCandidates([c], [subject('s1', true)], nothingLinked);
        expect(proposalBySubject.size).toBe(0);
        expect(trayCandidates).toEqual([c]);
    });

    it('trays a candidate suggesting a subject that already has a decision', () => {
        const c = candidate('c1', { subjectId: 's1' });
        const { trayCandidates } = routeCandidates([c], [subject('s1')], id => id === 's1');
        expect(trayCandidates).toEqual([c]);
    });

    it('trays a conflicting candidate rather than proposing it', () => {
        const c = candidate('c1', { subjectId: 's1', conflict: { subjectId: 's2' } });
        const { proposalBySubject, trayCandidates } = routeCandidates([c], [subject('s1')], nothingLinked);
        expect(proposalBySubject.size).toBe(0);
        expect(trayCandidates).toEqual([c]);
    });

    it('gives a subject only its first proposal and trays the rest', () => {
        const first = candidate('c1', { subjectId: 's1' });
        const second = candidate('c2', { subjectId: 's1' });
        const { proposalBySubject, trayCandidates } =
            routeCandidates([first, second], [subject('s1')], nothingLinked);
        expect(proposalBySubject.get('s1')).toBe(first);
        expect(trayCandidates).toEqual([second]);
    });

    it('routes every candidate exactly once — the tray count the tile reports', () => {
        // The unplaced-documents tile counts trayCandidates, so a candidate that
        // falls through both branches, or lands in both, misreports the tile.
        const cs = [
            candidate('c1', { subjectId: 's1' }),
            candidate('c2', { subjectId: 's1' }),
            candidate('c3'),
            candidate('c4', { subjectId: 's2', conflict: { subjectId: 's1' } }),
            candidate('c5', { subjectId: 'gone' }),
        ];
        const { proposalBySubject, trayCandidates } =
            routeCandidates(cs, [subject('s1'), subject('s2')], nothingLinked);
        expect(proposalBySubject.size + trayCandidates.length).toBe(cs.length);
        expect(trayCandidates.map(c => c.id)).toEqual(['c2', 'c3', 'c4', 'c5']);
    });

    it('keys a conflict by the subject already holding the ADA, first one winning', () => {
        const first = candidate('c1', { conflict: { subjectId: 's1' } });
        const second = candidate('c2', { conflict: { subjectId: 's1' } });
        const { conflictsByHolder } = routeCandidates([first, second], [subject('s1')], nothingLinked);
        expect(conflictsByHolder.get('s1')).toBe(first);
        expect(conflictsByHolder.size).toBe(1);
    });
});

describe('isLikelyMatch', () => {
    it('reads a confidence at the threshold as likely', () => {
        expect(isLikelyMatch({ confidence: LIKELY_MATCH_THRESHOLD })).toBe(true);
    });

    it('says nothing below the threshold, where a number would only make a person hesitate', () => {
        expect(isLikelyMatch({ confidence: 0.4 })).toBe(false);
    });

    it('says nothing when the resolver reported no confidence', () => {
        expect(isLikelyMatch({ confidence: null })).toBe(false);
    });
});

describe('splitWaitingSubjects', () => {
    const subjects = [
        { id: 's1', withdrawn: false },
        { id: 's2', withdrawn: false },
        { id: 's3', withdrawn: false },
        { id: 's4', withdrawn: true },
    ];

    it('separates the subjects a proposal waits on from the ones needing a number', () => {
        const proposals = new Map([['s1', { id: 'c1' }]]);
        const result = splitWaitingSubjects(subjects, (id) => id === 's3', proposals);
        expect(result.proposed.map(s => s.id)).toEqual(['s1']);
        expect(result.plain.map(s => s.id)).toEqual(['s2']);
    });

    it('leaves a withdrawn subject out of both: it never needs a decision', () => {
        const result = splitWaitingSubjects(subjects, () => false, new Map());
        expect(result.proposed.concat(result.plain).map(s => s.id)).not.toContain('s4');
    });
});

describe('attentionCount and estimateWork', () => {
    const routed = {
        unplaced: [{ id: 'c2' }, { id: 'c3' }],
        conflicts: [{ holderId: 's9', candidate: { id: 'c4' } }],
    };
    const waiting = { proposed: [{ id: 's1' }], plain: [{ id: 's2' }] };

    it('counts every subject waiting and every decision waiting, and nothing twice', () => {
        // 2 subjects (one of them the proposal's) + 2 tray + 1 conflict
        expect(attentionCount(routed, waiting)).toBe(5);
    });

    it('estimates in whole minutes, rounded up', () => {
        // 20s proposal + 40s plain + 2x40s tray + 40s conflict = 180s
        expect(estimateWork(routed, waiting)).toEqual({ kind: 'minutes', minutes: 3 });
    });

    it('says less than a minute rather than round a small board up', () => {
        const small = { unplaced: [], conflicts: [] };
        expect(estimateWork(small, { proposed: [{ id: 's1' }], plain: [] })).toEqual({ kind: 'underMinute' });
    });

    it('is empty and instant with nothing outstanding', () => {
        const none = { unplaced: [], conflicts: [] };
        expect(attentionCount(none, { proposed: [], plain: [] })).toBe(0);
        expect(estimateWork(none, { proposed: [], plain: [] })).toEqual({ kind: 'underMinute' });
    });
});

describe('meetingDocumentQueues', () => {
    const subject = (id: string, withdrawn = false) => ({ id, withdrawn });
    const candidate = (id: string, subjectId: string | null, holder: string | null = null) =>
        ({ id, subjectId, conflict: holder ? { subjectId: holder } : null });
    const none = () => false;

    test('a candidate proposing itself on a waiting subject is neither unplaced nor a conflict', () => {
        const q = meetingDocumentQueues([candidate('c1', 's1')], [subject('s1')], none);
        expect(q.unplaced).toEqual([]);
        expect(q.conflicts).toEqual([]);
        expect(q.proposalBySubject.get('s1')?.id).toBe('c1');
    });

    test('a conflict counts once, not also as an unplaced document', () => {
        const q = meetingDocumentQueues([candidate('c1', 's1', 'holder')], [subject('s1')], none);
        expect(q.conflicts.map(c => [c.holderId, c.candidate.id])).toEqual([['holder', 'c1']]);
        expect(q.unplaced).toEqual([]);
    });

    test('a second claim on the same holder waits in the tray', () => {
        const q = meetingDocumentQueues(
            [candidate('c1', 's1', 'holder'), candidate('c2', 's2', 'holder')], [subject('s1'), subject('s2')], none);
        expect(q.conflicts.map(c => c.candidate.id)).toEqual(['c1']);
        expect(q.unplaced.map(c => c.id)).toEqual(['c2']);
    });

    test('a candidate with no subject, or one for a decided or withdrawn subject, waits in the tray', () => {
        const decided = (id: string) => id === 's1';
        const q = meetingDocumentQueues(
            [candidate('c1', 's1'), candidate('c2', null), candidate('c3', 's3')],
            [subject('s1'), subject('s3', true)], decided);
        expect(q.unplaced.map(c => c.id)).toEqual(['c1', 'c2', 'c3']);
    });
});

describe('meetingPageQueues', () => {
    const subject = (id: string, o: Partial<{ withdrawn: boolean; agendaItemIndex: number | null; nonAgendaReason: string | null }> = {}) =>
        ({ id, withdrawn: false, agendaItemIndex: 1, nonAgendaReason: null, ...o });
    const candidate = (id: string, subjectId: string) => ({ id, subjectId, conflict: null });
    const none = () => false;

    test('proposes on a pending agenda or out-of-agenda subject, and never on a withdrawn or a before-agenda one', () => {
        const subjects = [
            subject('item'),
            subject('out', { agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' }),
            subject('gone', { withdrawn: true }),
            // The agenda PDF can give a before-agenda subject an index: it is still not on the record.
            subject('pre', { agendaItemIndex: 0, nonAgendaReason: 'beforeAgenda' }),
        ];
        const q = meetingPageQueues(
            [candidate('c-item', 'item'), candidate('c-out', 'out'), candidate('c-gone', 'gone'), candidate('c-pre', 'pre')],
            subjects, none);
        expect([...q.proposalBySubject.entries()].map(([s, c]) => [s, c.id])).toEqual([['item', 'c-item'], ['out', 'c-out']]);
        expect(q.unplaced.map(c => c.id)).toEqual(['c-gone', 'c-pre']);
        expect(q.conflicts).toEqual([]);
    });
});

describe('linksToRead', () => {
    const lastPollAt = '2026-12-20T12:00:00.000Z';
    const before = '2026-12-20T11:59:00.000Z';
    const after = '2026-12-20T12:01:00.000Z';
    const link = (over: Partial<Parameters<typeof linksToRead>[0][number]> = {}) =>
        ({ subjectId: 's1', createdAt: after, updatedAt: after, createdBy: {}, extractorVersion: null, pdfUrl: 'https://example.org/d.pdf', enteredByOffice: false, ...over });
    const count = (decision: ReturnType<typeof link>, poll: string | null = lastPollAt, votes = false) => linksToRead([decision], () => votes, poll);

    test('counts what a person linked after the last poll, also during it, and everything when no poll ran', () => {
        expect(count(link())).toBe(1);
        expect(count(link({ createdAt: before }), null)).toBe(1);
    });

    test('leaves out what a poll already tried, what a poll linked, and what is read', () => {
        expect(count(link({ createdAt: before }))).toBe(0);
        expect(count(link({ createdBy: null }))).toBe(0);
        expect(count(link({ extractorVersion: '4' }))).toBe(0);
        expect(count(link(), lastPollAt, true)).toBe(0);
    });

    test('counts a document linked to an older entry of the office, and no entry without a document', () => {
        const entry = link({ enteredByOffice: true, createdAt: before });
        expect(count(entry, lastPollAt, true)).toBe(1);
        expect(count({ ...entry, updatedAt: before }, lastPollAt, true)).toBe(0);
        expect(count({ ...entry, pdfUrl: null, createdBy: null })).toBe(0);
    });
});
