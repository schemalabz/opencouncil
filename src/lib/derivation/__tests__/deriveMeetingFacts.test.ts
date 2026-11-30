import { readFileSync } from 'fs';
import { decisionConventionsSchema, type DecisionConventions } from '@/lib/decisionConventions';
import { deriveMeetingFacts } from '../deriveMeetingFacts';
import type { DerivationInput } from '../types';

const base: DerivationInput = {
    cityId: 'c', meetingId: 'm', mayorPersonId: 'mayor', presidentPersonId: null, secretaryPersonId: null, subjectIdsWithStoredVotes: [], entries: [], members: new Map(),
    bodyType: null, cityMayorPersonId: null,
    subjects: [{ id: 's1', name: 'one', agendaItemIndex: 1, nonAgendaReason: null, decisionNumber: '10' }, { id: 's2', name: 'two', agendaItemIndex: 2, nonAgendaReason: null, decisionNumber: '11' }],
    rollCall: [{ personId: 'p1', status: 'PRESENT', source: 'decision' }, { personId: 'p2', status: 'PRESENT', source: 'decision' }, { personId: 'mayor', status: 'ABSENT', source: 'decision' }],
    events: [],
    documents: [
        { subjectId: 's1', decisionId: 'd1', voteResultPhrase: 'Ομόφωνα', namedVotes: [], tally: null, presentIds: null, absentIds: null, rollCallPresentIds: null, rollCallAbsentIds: null, lists: { rollCallPresent: [], rollCallAbsent: [], decisionPresent: [] }, statedChanges: [], perVoteAbsences: [], nameMatches: null, unmatchedNames: ['Άγνωστος Α.'], incomplete: false, rollCallLayout: 'present_and_absent', declaredItemNumber: 1, declaredOutOfAgenda: false, mayorPresent: false, presidedById: 'p9', presidedByName: 'Αντιπρόεδρος', actingSecretaryId: null, hasExtraction: true, statesBodyDecision: false, closingBlockCut: false, closingReadFailed: false },
        { subjectId: 's2', decisionId: 'd2', voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }], tally: null, presentIds: null, absentIds: null, rollCallPresentIds: null, rollCallAbsentIds: null, lists: { rollCallPresent: [], rollCallAbsent: [], decisionPresent: [] }, statedChanges: [], perVoteAbsences: [], nameMatches: null, unmatchedNames: [], incomplete: true, rollCallLayout: 'present_and_absent', declaredItemNumber: 2, declaredOutOfAgenda: false, mayorPresent: false, presidedById: 'p8', presidedByName: 'Άλλος', actingSecretaryId: null, hasExtraction: true, statesBodyDecision: false, closingBlockCut: false, closingReadFailed: false },
    ],
    conventions: { version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'], statesPerDecisionAttendance: false,
        statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only', mayorStatedSeparately: true, provenance: { source: 'profile' } },
};

describe('deriveMeetingFacts', () => {
    it('produces rows for every subject and the document-level issues', () => {
        const out = deriveMeetingFacts(base);
        expect(out.attendance.filter(a => a.subjectId === 's1').map(a => a.personId).sort()).toEqual(['p1', 'p2']);
        expect(out.votes).toEqual(expect.arrayContaining([
            { subjectId: 's1', personId: 'p1', voteType: 'FOR', origin: 'inferred' },
            { subjectId: 's2', personId: 'p2', voteType: 'AGAINST', origin: 'stated' },
            { subjectId: 's2', personId: 'p1', voteType: 'FOR', origin: 'inferred' },
        ]));
        const codes = out.issues.map(i => i.code).sort();
        expect(codes).toEqual(['CONVENTIONS_UNCONFIRMED', 'INCOMPLETE_READ', 'PRESIDING_DISAGREES', 'UNMATCHED_NAME']);
        expect(out.issues.find(i => i.code === 'UNMATCHED_NAME')).toMatchObject({ subjectId: 's1', decisionId: 'd1', rawText: 'Άγνωστος Α.' });
    });
    it('keeps each presiding member as an id and the name the page printed, so a reader never sees an id', () => {
        const out = deriveMeetingFacts(base);
        expect(out.issues.find(i => i.code === 'PRESIDING_DISAGREES')?.params).toEqual({ presiding: [
            { personId: 'p9', name: 'Αντιπρόεδρος' }, { personId: 'p8', name: 'Άλλος' },
        ] });
    });
    it('derives no attendance without a roll call, and leaves saying why to the guard', () => {
        const page = (present: string[], absent: string[]) => ({ ...base.documents[0], rollCallPresentIds: present, rollCallAbsentIds: absent });
        const out = deriveMeetingFacts({ ...base, rollCall: [], documents: [page(['p1'], ['p2']), page(['p2'], ['p1'])] });
        expect(out.attendance).toEqual([]);
        expect(out.issues.filter(i => i.code === 'NO_ROLL_CALL')).toEqual([]);
    });
    it('is deterministic', () => {
        expect(deriveMeetingFacts(base)).toEqual(deriveMeetingFacts(base));
    });
    it('a member a per-decision present list omits is absent, and gets no inferred FOR', () => {
        const out = deriveMeetingFacts({
            ...base,
            conventions: { ...base.conventions!, statesPerDecisionAttendance: true, rollCallLayout: 'present_only' },
            documents: [{ ...base.documents[0], presentIds: ['p1'], absentIds: null }, base.documents[1]],
        });
        expect(out.attendance.find(a => a.subjectId === 's1' && a.personId === 'p2')).toMatchObject({ status: 'ABSENT', origin: 'stated' });
        expect(out.votes.filter(v => v.subjectId === 's1').map(v => v.personId)).toEqual(['p1']);
        expect(out.issues.filter(i => i.code === 'IMPLIED_CHANGE')).toHaveLength(1);
    });
    it('reports the layout a document printed against the one the body was profiled with', () => {
        const out = deriveMeetingFacts({ ...base, documents: [{ ...base.documents[0], rollCallLayout: 'composition_and_absent' }, base.documents[1]] });
        expect(out.issues.filter(i => i.code === 'LAYOUT_DISAGREES')).toEqual([
            expect.objectContaining({ subjectId: 's1', decisionId: 'd1', params: { expected: 'present_and_absent', found: 'composition_and_absent' } }),
        ]);
    });
    it('a body whose layout varies is contradicted by no single document', () => {
        const out = deriveMeetingFacts({
            ...base, conventions: { ...base.conventions!, rollCallLayout: 'mixed' },
            documents: [{ ...base.documents[0], rollCallLayout: 'composition_and_absent' }, base.documents[1]],
        });
        expect(out.issues.filter(i => i.code === 'LAYOUT_DISAGREES')).toEqual([]);
    });
    it('reports a document whose declared item number is not the one it is linked to', () => {
        const out = deriveMeetingFacts({ ...base, documents: [{ ...base.documents[0], declaredItemNumber: 7 }, base.documents[1]] });
        expect(out.issues.filter(i => i.code === 'ITEM_NUMBER_DISAGREES')).toEqual([
            expect.objectContaining({ subjectId: 's1', decisionId: 'd1', params: { declared: 7, linked: 1 } }),
        ]);
    });
    it('an out-of-agenda document counts its own items, so its number is never compared', () => {
        // Both sides differ here on purpose: the subject carries no agendaItemIndex
        // and «3ο θέμα εκτός ημερήσιας διάταξης» counts the out-of-agenda items.
        const out = deriveMeetingFacts({
            ...base,
            subjects: [{ ...base.subjects[0], agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' }, base.subjects[1]],
            documents: [{ ...base.documents[0], declaredItemNumber: 3, declaredOutOfAgenda: true }, base.documents[1]],
        });
        expect(out.issues.filter(i => i.code === 'ITEM_NUMBER_DISAGREES')).toEqual([]);
    });
    it('warns when a page names voters unlike its body, and changes no vote row', () => {
        const namesFor = { ...base.documents[0], namedVotes: [{ personId: 'p1', vote: 'FOR' as const }] };
        const out = deriveMeetingFacts({ ...base, documents: [namesFor, base.documents[1]] });
        expect(out.issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED')).toEqual([
            expect.objectContaining({ subjectId: 's1', params: { expected: 'dissenters_only' } }),
        ]);
        const all = deriveMeetingFacts({ ...base, conventions: { ...base.conventions!, namedVoters: 'all' } });
        expect(all.issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED').map(i => i.subjectId)).toEqual(['s1', 's2']);
    });

    it('accepts a unanimous page whose named voters all cast one vote, on a body that names every voter', () => {
        // Athens 4η 9ΖΘΨΩ6Μ-Θ0Ζ: nine members named ΚΑΤΑ, then «ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ Δεν εγκρίνει».
        const conventions = { ...base.conventions!, namedVoters: 'all' as const };
        const rejection = { ...base.documents[0], voteResultPhrase: 'ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ', namedVotes: [{ personId: 'p1', vote: 'AGAINST' as const }, { personId: 'p2', vote: 'AGAINST' as const }] };
        const unexpected = (documents: DerivationInput['documents']) =>
            deriveMeetingFacts({ ...base, conventions, documents }).issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED').map(i => i.subjectId);
        expect(unexpected([rejection])).toEqual([]);
        // Two different votes under «ομόφωνα», or one vote under a majority, still name nobody FOR.
        expect(unexpected([{ ...rejection, namedVotes: [{ personId: 'p1', vote: 'AGAINST' }, { personId: 'p2', vote: 'ABSTAIN' }] }])).toEqual(['s1']);
        expect(unexpected([{ ...rejection, voteResultPhrase: 'Κατά πλειοψηφία' }])).toEqual(['s1']);
        // The page must name every member present: p1 and p2 are present, and only p1 is named.
        // Nobody FOR under «ομόφωνα» with a partial list is the symptom of lost FOR names.
        expect(unexpected([{ ...rejection, namedVotes: [{ personId: 'p1', vote: 'AGAINST' }] }])).toEqual(['s1']);
        // With no presence known, a page of one vote may have named every member.
        const unknownPresence = (doc: DerivationInput['documents'][number]) => deriveMeetingFacts({ ...base, conventions, rollCall: [], documents: [doc] })
            .issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED').map(i => i.subjectId);
        expect(unknownPresence(rejection)).toEqual([]);
        expect(unknownPresence({ ...rejection, namedVotes: [{ personId: 'p1', vote: 'AGAINST' }, { personId: 'p2', vote: 'ABSTAIN' }] })).toEqual(['s1']);
        expect(unknownPresence({ ...rejection, voteResultPhrase: 'Κατά πλειοψηφία' })).toEqual(['s1']);
    });

    it.each([
        ['roll call', (presentIds: string[]) => ({ rollCallPresentIds: presentIds, rollCallAbsentIds: [] })],
        ['member list', (presentIds: string[]) => ({ rollCallPresentIds: null, rollCallAbsentIds: null, presentIds })],
    ])('judges a unanimous rejection by the %s of its own page, where the pages resolve no roll call', (_what, prints) => {
        const page = (index: number, presentIds: string[], named: string[]) => ({ ...base.documents[index], ...prints(presentIds),
            voteResultPhrase: 'ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ', namedVotes: named.map(personId => ({ personId, vote: 'AGAINST' as const })) });
        const out = deriveMeetingFacts({ ...base, conventions: { ...base.conventions!, namedVoters: 'all' },
            documents: [page(0, ['p1', 'p2'], ['p1']), page(1, ['p1'], ['p1'])],
            rollCall: [{ personId: 'p1', status: 'PRESENT', source: 'manual' }, { personId: 'p2', status: 'PRESENT', source: 'manual' }] });
        expect(out.rollCall).toEqual([]);
        // The first page lost the vote of p2. The second names everyone it has present.
        expect(out.issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED').map(i => i.subjectId)).toEqual(['s1']);
    });

    it.each([
        ['out for this vote', { perVoteAbsences: [{ personId: 'p2', decisionNumberFrom: null, decisionNumberTo: null, rawText: 'εκτός αίθουσας' }] }],
        ['under ΑΠΟΝΤΕΣ too', { rollCallAbsentIds: ['p2'] }],
    ])('accepts a unanimous rejection that does not name a member whom its own page has %s, where the pages resolve no roll call', (_what, over) => {
        const page = (index: number, presentIds: string[]) => ({ ...base.documents[index], rollCallPresentIds: presentIds, rollCallAbsentIds: [] as string[],
            voteResultPhrase: 'ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ', namedVotes: [{ personId: 'p1', vote: 'AGAINST' as const }] });
        const out = deriveMeetingFacts({ ...base, conventions: { ...base.conventions!, namedVoters: 'all' },
            documents: [{ ...page(0, ['p1', 'p2']), ...over }, page(1, ['p1'])],
            rollCall: [{ personId: 'p1', status: 'PRESENT', source: 'manual' }, { personId: 'p2', status: 'PRESENT', source: 'manual' }] });
        expect(out.rollCall).toEqual([]);
        expect(out.issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED')).toEqual([]);
    });

    it.each(['all', 'all_when_split'] as const)('does not judge a unanimous rejection by the attendance of the office, on a body that names %s', namedVoters => {
        const everyoneAgainst = { ...base.documents[0], rollCallPresentIds: null, rollCallAbsentIds: null, voteResultPhrase: 'ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ',
            namedVotes: [{ personId: 'p1', vote: 'AGAINST' as const }, { personId: 'p2', vote: 'AGAINST' as const }] };
        const out = deriveMeetingFacts({ ...base, conventions: { ...base.conventions!, namedVoters }, documents: [everyoneAgainst],
            rollCall: [{ personId: 'p1', status: 'PRESENT', source: 'manual' }, { personId: 'p2', status: 'PRESENT', source: 'manual' }] });
        expect(out.issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED')).toEqual([]);
    });

    it('expects every voter named on a split vote and nobody on a unanimous one, for an all_when_split body', () => {
        const conventions = { ...base.conventions!, namedVoters: 'all_when_split' as const };
        const page = (voteResultPhrase: string, namedVotes: DerivationInput['documents'][number]['namedVotes']) =>
            ({ ...base.documents[0], voteResultPhrase, namedVotes });
        const unexpected = (doc: DerivationInput['documents'][number]) =>
            deriveMeetingFacts({ ...base, conventions, documents: [doc] }).issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED').map(i => i.params);
        // As the body writes it: nobody under «Ομόφωνα», everyone under «κατά πλειοψηφία».
        expect(unexpected(page('Ομόφωνα', []))).toEqual([]);
        expect(unexpected(page('Κατά πλειοψηφία', [{ personId: 'p1', vote: 'FOR' }, { personId: 'p2', vote: 'AGAINST' }]))).toEqual([]);
        // A unanimous rejection names every voter with one vote.
        expect(unexpected(page('ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ', [{ personId: 'p1', vote: 'AGAINST' }, { personId: 'p2', vote: 'AGAINST' }]))).toEqual([]);
        expect(unexpected(page('ΑΠΟΦΑΣΙΖΕΙ ΟΜΟΦΩΝΑ', [{ personId: 'p2', vote: 'AGAINST' }]))).toEqual([{ expected: 'all_when_split' }]);
        // A split vote that names nobody, or only the dissenters, is unlike the body.
        expect(unexpected(page('Κατά πλειοψηφία', []))).toEqual([{ expected: 'all_when_split' }]);
        expect(unexpected(page('Κατά πλειοψηφία', [{ personId: 'p2', vote: 'AGAINST' }]))).toEqual([{ expected: 'all_when_split' }]);
        // A counted phrase that names no outcome does not say whether the vote was split.
        expect(unexpected(page('Με πέντε (5) θετικές ψήφους', []))).toEqual([]);
    });

    it('reports a vote the page names for a member its departure made absent', () => {
        // p2 left before item 2, and the page of item 2 still names p2 AGAINST.
        const out = deriveMeetingFacts({ ...base, events: [{ id: 'e1', personId: 'p2', kind: 'DEPARTURE', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: 1,
            anchorNonAgendaReason: null, anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'AFTER', rawText: 'αποχώρησε μετά το 1ο θέμα',
            reportingDocuments: 1, totalDocuments: 1, source: 'manual' }] });
        expect(out.issues.filter(i => i.code === 'VOTE_BY_ABSENT_MEMBER')).toEqual([
            expect.objectContaining({ subjectId: 's2', personId: 'p2', decisionId: 'd2', params: { vote: 'AGAINST' } }),
        ]);
        expect(out.votes).toContainEqual({ subjectId: 's2', personId: 'p2', voteType: 'AGAINST', origin: 'stated' });
        expect(deriveMeetingFacts(base).issues.filter(i => i.code === 'VOTE_BY_ABSENT_MEMBER')).toEqual([]);
    });

    it('reports a page that says ΑΠΟΦΑΣΙΖΕΙ and holds no vote result', () => {
        // sparta Ψ2Φ7Ω1Ν-Ι00: the read reached ΑΠΟΦΑΣΙΖΕΙ and lost the vote after it.
        const lost = { ...base.documents[0], statesBodyDecision: true, voteResultPhrase: null, tally: { FOR: null, AGAINST: null } };
        const noVote = (doc: DerivationInput['documents'][number]) =>
            deriveMeetingFacts({ ...base, documents: [doc] }).issues.filter(i => i.code === 'NO_VOTE_RESULT');
        expect(noVote(lost)).toEqual([{ code: 'NO_VOTE_RESULT', subjectId: 's1', decisionId: 'd1', source: 'decision', params: {} }]);
        expect(noVote({ ...lost, voteResultPhrase: '  ' })).toHaveLength(1);
        // Any trace of the vote, a page that does not decide, or a read already reported incomplete raises nothing.
        expect(noVote({ ...lost, voteResultPhrase: 'Ομόφωνα' })).toEqual([]);
        expect(noVote({ ...lost, namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })).toEqual([]);
        expect(noVote({ ...lost, tally: { FOR: 12 } })).toEqual([]);
        expect(noVote({ ...lost, statesBodyDecision: false })).toEqual([]);
        expect(noVote({ ...lost, incomplete: true })).toEqual([]);
    });

    it('reports a closing block the reader cut and a closing read that failed, once per page', () => {
        const closing = (doc: DerivationInput['documents'][number]) =>
            deriveMeetingFacts({ ...base, documents: [doc, base.documents[1]] }).issues.filter(i => i.code === 'CLOSING_BLOCK_CUT' || i.code === 'CLOSING_READ_FAILED');
        expect(closing({ ...base.documents[0], closingBlockCut: true })).toEqual([
            { code: 'CLOSING_BLOCK_CUT', subjectId: 's1', decisionId: 'd1', source: 'decision', params: {} },
        ]);
        expect(closing({ ...base.documents[0], closingReadFailed: true })).toEqual([
            { code: 'CLOSING_READ_FAILED', subjectId: 's1', decisionId: 'd1', source: 'decision', params: {} },
        ]);
        expect(closing({ ...base.documents[0], closingBlockCut: true, closingReadFailed: true }).map(i => i.code)).toEqual(['CLOSING_BLOCK_CUT', 'CLOSING_READ_FAILED']);
        // A page without the warnings raises neither.
        expect(closing(base.documents[0])).toEqual([]);
    });

    it("does not count the mayor's own FOR as naming voters", () => {
        const mayorFor = { ...base.documents[0], namedVotes: [{ personId: 'mayor', vote: 'FOR' as const }] };
        // cityMayorPersonId, not mayorPersonId: a mayor written apart from the
        // members is excluded from this check on every body, committees included.
        expect(deriveMeetingFacts({ ...base, cityMayorPersonId: 'mayor', documents: [mayorFor, base.documents[1]] }).issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED')).toEqual([]);
    });

    it('still derives when the present-list meaning is unknown', () => {
        const out = deriveMeetingFacts({ ...base, conventions: { ...base.conventions!, presentListMeaning: 'unknown' } });
        expect(out.votes.filter(v => v.origin === 'inferred').length).toBeGreaterThan(0);
        // No arrival is stated here, so the meaning could not have changed a row.
        expect(out.issues.filter(i => i.code === 'PRESENCE_UNKNOWN')).toEqual([]);
    });
    describe('per-vote absences on a per_decision body (C5)', () => {
        // Four items; the member p2 is out for the votes on items 2 and 3, and each of those pages says so.
        const subjects = [1, 2, 3, 4].map(i => ({ id: `s${i}`, name: `${i}`, agendaItemIndex: i, nonAgendaReason: null, decisionNumber: `${9 + i}` }));
        const conventions = { ...base.conventions!, presentListMeaning: 'per_decision' as const, statesPerDecisionAttendance: true };
        const outForVote = [{ personId: 'p2', decisionNumberFrom: null, decisionNumberTo: null, rawText: 'απουσίαζε ο p2' }];
        const pageOf = (i: number, present: string[], absent: string[], members: string[], out: boolean) => ({
            ...base.documents[0], subjectId: `s${i}`, decisionId: `d${i}`, unmatchedNames: [], presidedById: null, presidedByName: null,
            rollCallPresentIds: present, rollCallAbsentIds: absent, presentIds: members, perVoteAbsences: out ? outForVote : [],
        });
        const derive = (documents: DerivationInput['documents']) => deriveMeetingFacts({ ...base, rollCall: [], mayorPersonId: null, subjects, conventions, documents });
        const absentOn = (out: ReturnType<typeof derive>) => subjects.filter(s => out.attendance.some(a => a.subjectId === s.id && a.personId === 'p2' && a.status === 'ABSENT')).map(s => s.id);
        const attendanceIssues = (out: ReturnType<typeof derive>) => out.issues.filter(i => ['SOURCES_DISAGREE', 'IMPLIED_CHANGE', 'LIST_DROPS_PRESENT', 'LIST_ADDS_ABSENT'].includes(i.code));

        it('raises no contradiction where the pages own lists already mark the member absent', () => {
            const out = derive([
                pageOf(1, ['p1', 'p2'], [], ['p1', 'p2'], false), pageOf(2, ['p1'], ['p2'], ['p1'], true),
                pageOf(3, ['p1'], ['p2'], ['p1'], true), pageOf(4, ['p1', 'p2'], [], ['p1', 'p2'], false),
            ]);
            expect(out.events.map(e => [e.kind, e.anchorSubjectId])).toEqual([['DEPARTURE', 's2'], ['ARRIVAL', 's4']]);
            expect(absentOn(out)).toEqual(['s2', 's3']);
            expect(attendanceIssues(out)).toEqual([]);
        });

        it('keeps the member absent on a later page of the run whose roll call lists them present', () => {
            // ΠΑΡΟΝΤΕΣ names p2 on items 2 and 3. ΤΑ ΜΕΛΗ leaves p2 out: `documentFactsFromDecision` removes a member out for the vote.
            const out = derive([
                pageOf(1, ['p1', 'p2'], [], ['p1', 'p2'], false), pageOf(2, ['p1', 'p2'], [], ['p1'], true),
                pageOf(3, ['p1', 'p2'], [], ['p1'], true), pageOf(4, ['p1', 'p2'], [], ['p1', 'p2'], false),
            ]);
            expect(absentOn(out)).toEqual(['s2', 's3']);
            expect(attendanceIssues(out)).toEqual([]);
        });
    });

    describe('a member list the reader cut (Argos ΔΣ 3/12/2025)', () => {
        // Decision 359/2025 (62ΟΒΩΨΔ-Ε7Π): ΤΑ ΜΕΛΗ runs onto page 6 and the reader kept names 1–13. The page's roll
        // call has the mayor, the president and 20 members present; the page names four members ΚΑΤΑ and one ΠΑΡΩΝ,
        // all five among the lost names. Decision 360/2025 prints its whole list.
        const members = Array.from({ length: 20 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`);
        const dissenters = ['m15', 'm16', 'm17', 'm18', 'm19'];
        const conventions = { ...base.conventions!, presentListMeaning: 'per_decision' as const, statesPerDecisionAttendance: true };
        const page = (i: number, list: string[], namedVotes: DerivationInput['documents'][number]['namedVotes']) => ({
            ...base.documents[0], subjectId: `s${i}`, decisionId: `d${i}`, unmatchedNames: [], presidedById: null, presidedByName: null,
            voteResultPhrase: 'Κατά πλειοψηφία', rollCallPresentIds: ['mayor', 'pres', ...members], rollCallAbsentIds: [], presentIds: list, namedVotes,
        });
        const out = deriveMeetingFacts({
            ...base, rollCall: [], presidentPersonId: 'pres', conventions,
            documents: [
                page(1, members.slice(0, 13), [...dissenters.slice(0, 4).map(personId => ({ personId, vote: 'AGAINST' as const })), { personId: 'm19', vote: 'PRESENT' as const }]),
                { ...page(2, members, []), voteResultPhrase: 'Ομόφωνα' },
            ],
        });
        const present = (subjectId: string) => out.attendance.filter(a => a.subjectId === subjectId && a.status === 'PRESENT').length;
        const votes = (subjectId: string, type: string) => out.votes.filter(v => v.subjectId === subjectId && v.voteType === type).length;

        it('derives 21 present and 16 FOR on the cut subject, with one LIST_CUT and no vote by an absent member', () => {
            expect(present('s1')).toBe(21);
            expect([votes('s1', 'FOR'), votes('s1', 'AGAINST'), votes('s1', 'PRESENT')]).toEqual([16, 4, 1]);
            expect(out.votes.filter(v => v.subjectId === 's1' && dissenters.includes(v.personId)).every(v => v.origin === 'stated')).toBe(true);
            expect(out.issues.filter(i => i.code === 'LIST_CUT')).toEqual([expect.objectContaining({ subjectId: 's1', params: { listed: 13, expected: 20, voters: 5 } })]);
            expect(out.issues.filter(i => ['VOTE_BY_ABSENT_MEMBER', 'LIST_DROPS_PRESENT', 'IMPLIED_CHANGE', 'TALLY_MISMATCH'].includes(i.code))).toEqual([]);
        });
        it('leaves the subject whose list is whole as it is: 21 present, 21 FOR, the mayor without a vote', () => {
            expect(present('s2')).toBe(21);
            expect(votes('s2', 'FOR')).toBe(21);
            expect(out.attendance.some(a => a.personId === 'mayor')).toBe(false);
        });
        it('keeps a genuine vote by an absent member: a voter the page and its list both have absent', () => {
            // Vrilissia ΔΣ 70/2026 (9Ο6ΒΩ9Ρ-Τ5Β): the page's roll call and its list leave the member out, and the reader
            // names them FOR. The vote is the misread, so the list stands and the issue stays.
            const vr = deriveMeetingFacts({
                ...base, rollCall: [], mayorPersonId: null, conventions: { ...base.conventions!, statesPerDecisionAttendance: true },
                documents: [{ ...base.documents[0], unmatchedNames: [], presidedById: null, presidedByName: null, voteResultPhrase: 'Κατά πλειοψηφία',
                    rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'], presentIds: ['p1'], namedVotes: [{ personId: 'p2', vote: 'FOR' }] }],
            });
            expect(vr.issues.filter(i => i.code === 'VOTE_BY_ABSENT_MEMBER')).toEqual([expect.objectContaining({ subjectId: 's1', personId: 'p2' })]);
            expect(vr.issues.filter(i => i.code === 'LIST_CUT')).toEqual([]);
        });
    });

    describe('the roll call and the changes the pages state', () => {
        const departure = { personId: 'p2', kind: 'DEPARTURE' as const, anchorKind: 'AGENDA_ITEM' as const, anchorAgendaItemIndex: 1, anchorNonAgendaReason: null,
            anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'AFTER' as const, rawText: 'αποχώρησε μετά το 1ο θέμα' };
        const pages = base.documents.map(d => ({ ...d, rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [], statedChanges: [departure] }));

        it('are resolved over every page and returned as output, and the replay reads them', () => {
            const out = deriveMeetingFacts({ ...base, rollCall: [], documents: pages });
            expect(out.rollCall).toEqual([{ personId: 'p1', status: 'PRESENT', source: 'decision' }, { personId: 'p2', status: 'PRESENT', source: 'decision' }]);
            expect(out.events).toEqual([expect.objectContaining({ personId: 'p2', kind: 'DEPARTURE', reportingDocuments: 2, totalDocuments: 2, source: 'decision' })]);
            expect(out.attendance.find(a => a.subjectId === 's2' && a.personId === 'p2')).toMatchObject({ status: 'ABSENT' });
        });

        it('rank below a row another source states', () => {
            const out = deriveMeetingFacts({ ...base, rollCall: [{ personId: 'p1', status: 'ABSENT', source: 'manual' }], documents: pages });
            expect(out.attendance.find(a => a.subjectId === 's1' && a.personId === 'p1')).toMatchObject({ status: 'ABSENT' });
            // Nothing writes a roll-call row of another source yet, so the
            // disagreement is resolved without a report (rankRollCall).
            expect(out.issues.filter(i => i.code === 'SOURCES_DISAGREE')).toEqual([]);
            // The output is the pages' own statement, not the ranked result.
            expect(out.rollCall.find(r => r.personId === 'p1')).toMatchObject({ status: 'PRESENT', source: 'decision' });
        });

        it('a member who joined and left during one item casts no vote on the items after it', () => {
            // Corfu ΔΣ 10/12/2026 (Ψ06Ρ46ΜΓ2Α-ΠΤΓ): the page names p3 in neither list, and prints «συνδέθηκε κατά τη συζήτηση
            // του 3ου θέματος» and «αποσυνδέθηκε κατά τη συζήτηση του 3ου θέματος». The site had them FOR on 14 decisions.
            const during = { ...departure, personId: 'p3', timing: 'DURING' as const };
            const out = deriveMeetingFacts({ ...base, rollCall: [], documents: pages.map(d => ({ ...d, statedChanges: [
                { ...during, kind: 'ARRIVAL' as const, rawText: 'συνδέθηκε κατά τη συζήτηση του 1ου θέματος' },
                { ...during, rawText: 'αποσυνδέθηκε κατά τη συζήτηση του 1ου θέματος' },
            ] })) });
            expect(out.attendance.filter(a => a.personId === 'p3').map(a => [a.subjectId, a.status])).toEqual([['s1', 'ABSENT'], ['s2', 'ABSENT']]);
            expect(out.votes.filter(v => v.personId === 'p3')).toEqual([]);
            // Both changes stay in the output, because the minutes print them.
            expect(out.events.map(e => e.kind)).toEqual(['ARRIVAL', 'DEPARTURE']);
            expect(out.issues.filter(i => i.code === 'SOURCES_DISAGREE')).toEqual([]);
        });
    });

    describe('the office entry (issue 1029)', () => {
        const manualRollCall = [
            { personId: 'p1', status: 'PRESENT' as const, source: 'manual' as const },
            { personId: 'p2', status: 'PRESENT' as const, source: 'manual' as const },
            { personId: 'p3', status: 'PRESENT' as const, source: 'manual' as const },
        ];
        // p3 left after item 1, as the office entered it.
        const departure = {
            id: 'e1', personId: 'p3', kind: 'DEPARTURE' as const, anchorKind: 'AGENDA_ITEM' as const, anchorAgendaItemIndex: 1,
            anchorNonAgendaReason: null, anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'AFTER' as const,
            rawText: '', reportingDocuments: 1, totalDocuments: 1, source: 'manual' as const,
        };
        const entered = {
            ...base, conventions: { ...base.conventions!, provenance: { source: 'manual' as const } },
            rollCall: manualRollCall, events: [departure], documents: [],
            members: new Map(['p1', 'p2', 'p3'].map(id => [id, { partyId: id === 'p1' ? 'x' : 'y', onBody: true }])),
            entries: [
                { subjectId: 's1', decisionId: 'd1', voteResultPhrase: 'Ομόφωνα', decisionNumber: '10', noDecision: false, picks: [{ kind: 'person' as const, personId: 'p2', vote: 'ABSTAIN' as const }] },
                { subjectId: 's2', decisionId: 'd2', voteResultPhrase: 'Κατά πλειοψηφία', decisionNumber: '11', noDecision: false, picks: [{ kind: 'person' as const, personId: 'p2', vote: 'AGAINST' as const }] },
            ],
        };

        it('takes the votes from the entry and infers FOR for the other members present at the item (G5)', () => {
            const out = deriveMeetingFacts(entered);
            expect(out.votes.filter(v => v.subjectId === 's2')).toEqual([
                { subjectId: 's2', personId: 'p2', voteType: 'AGAINST', origin: 'stated' },
                { subjectId: 's2', personId: 'p1', voteType: 'FOR', origin: 'inferred' },
            ]);
            // p3 left after item 1: present and voting at item 1, absent at item 2.
            expect(out.votes.filter(v => v.subjectId === 's1').map(v => [v.personId, v.voteType])).toEqual([['p2', 'ABSTAIN'], ['p1', 'FOR'], ['p3', 'FOR']]);
            expect(out.issues).toEqual([]);
        });

        it('keeps the entry when a later document states other votes and another number, and reports each difference (G11)', () => {
            const page = { ...base.documents[1], subjectId: 's2', decisionId: 'd2', voteResultPhrase: 'Ομόφωνα', namedVotes: [], statedDecisionNumber: '12',
                unmatchedNames: [], incomplete: false, presidedById: null, presidedByName: null, rollCallLayout: null };
            const out = deriveMeetingFacts({ ...entered, documents: [page] });
            expect(out.votes.filter(v => v.subjectId === 's2').map(v => [v.personId, v.voteType])).toEqual([['p2', 'AGAINST'], ['p1', 'FOR']]);
            const differences = out.issues.filter(i => i.code === 'ENTRY_DISAGREES').map(i => ({ personId: i.personId, params: i.params, source: i.source }));
            expect(differences).toEqual([
                { personId: undefined, params: { kind: 'decisionNumber', entered: '11', document: '12' }, source: 'manual' },
                { personId: undefined, params: { kind: 'result', entered: 'majority', document: 'unanimous' }, source: 'manual' },
                { personId: 'p2', params: { kind: 'vote', entered: 'AGAINST', document: 'FOR' }, source: 'manual' },
            ]);
        });

        describe('of an item with no decision', () => {
            const noDecision = { subjectId: 's2', decisionId: 'd2', voteResultPhrase: null, decisionNumber: null, noDecision: true, picks: [] };
            const page = { ...base.documents[1], voteResultPhrase: null, namedVotes: [], incomplete: false };
            const derive = (documents: DerivationInput['documents'], over: Partial<DerivationInput> = {}) => {
                const out = deriveMeetingFacts({ ...entered, entries: [noDecision], documents, ...over });
                return { votes: out.votes, issues: out.issues };
            };
            const statesVote = [{ code: 'ENTRY_DISAGREES', subjectId: 's2', decisionId: 'd2', source: 'manual', params: { kind: 'noDecision' } }];

            it.each<[string, Partial<DerivationInput['documents'][number]>]>([
                ['an outcome', { voteResultPhrase: 'Ομόφωνα' }],
                ['both outcomes', { voteResultPhrase: 'α) ομόφωνα, β) κατά πλειοψηφία' }],
                ['a count that names nobody', { voteResultPhrase: 'ΥΠΕΡ 26 ΚΑΤΑ 6' }],
                ['a count in the tally only', { tally: { AGAINST: 6 } }],
                ['the vote of a member', { namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] }],
            ])('writes no vote and reports once a page that states %s', (_name, over) => {
                expect(derive([{ ...page, ...over }])).toEqual({ votes: [], issues: statesVote });
                // Before a roll call exists, no vote of the page can be inferred.
                expect(derive([{ ...page, ...over }], { rollCall: [], events: [] }).issues).toEqual(statesVote);
            });

            it('reports nothing for no page, and for a page that states no vote', () => {
                expect(derive([])).toEqual({ votes: [], issues: [] });
                expect(derive([{ ...page, voteResultPhrase: 'Το Συμβούλιο ενημερώθηκε', tally: { FOR: null, AGAINST: 0 } }])).toEqual({ votes: [], issues: [] });
            });
        });

        it('compares a page with the members that a party pick names now, not with the pick', () => {
            // Party y is p2 and p3, and p3 left before item 2: the entry and the page name the same dissenter.
            const entry = { ...entered.entries[1], picks: [{ kind: 'party' as const, partyId: 'y', vote: 'AGAINST' as const }] };
            const page = { ...base.documents[1], incomplete: false, unmatchedNames: [], statedDecisionNumber: '11' };
            const votesDiffer = (events: typeof entered.events) => deriveMeetingFacts({ ...entered, events, entries: [entry], documents: [page] })
                .issues.filter(i => i.code === 'ENTRY_DISAGREES').map(i => i.personId);
            expect(votesDiffer([departure])).toEqual([]);
            expect(votesDiffer([])).toEqual(['p3']);
        });

        it('reports a roll call the pages state differently from the entry, and keeps the entry', () => {
            const page = { ...base.documents[0], rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: ['p3'] };
            const out = deriveMeetingFacts({ ...entered, documents: [page] });
            expect(out.issues.filter(i => i.code === 'ENTRY_DISAGREES' && i.params.kind === 'rollCall')).toEqual([
                expect.objectContaining({ personId: 'p3', params: { kind: 'rollCall', entered: 'PRESENT', document: 'ABSENT' } }),
            ]);
            expect(out.attendance.find(a => a.subjectId === 's1' && a.personId === 'p3')?.status).toBe('PRESENT');
        });

        describe('the attendance the office entered, against the lists and the changes of the pages', () => {
            const three = [1, 2, 3].map(i => ({ id: `s${i}`, name: `${i}`, agendaItemIndex: i, nonAgendaReason: null, decisionNumber: `${9 + i}` }));
            const unanimous = three.map((s, i) => ({ subjectId: s.id, decisionId: `d${i + 1}`, voteResultPhrase: 'Ομόφωνα', decisionNumber: s.decisionNumber, noDecision: false, picks: [] }));
            const page = (i: number, over: Partial<DerivationInput['documents'][number]> = {}) => ({
                ...base.documents[0], subjectId: `s${i}`, decisionId: `d${i}`, declaredItemNumber: i, unmatchedNames: [], presidedById: null, presidedByName: null, rollCallLayout: null, ...over,
            });
            const derive = (conventions: Partial<NonNullable<DerivationInput['conventions']>>, over: Partial<DerivationInput>) => deriveMeetingFacts({
                ...entered, subjects: three, entries: unanimous, events: [], conventions: { ...entered.conventions, ...conventions }, ...over,
            });
            const statusOf = (out: ReturnType<typeof derive>, personId: string) => three.map(s => out.attendance.find(a => a.subjectId === s.id && a.personId === personId)?.status);
            const votesOf = (out: ReturnType<typeof derive>, personId: string) => three.map(s => out.votes.find(v => v.subjectId === s.id && v.personId === personId)?.voteType);
            const differences = (out: ReturnType<typeof derive>) => out.issues.map(i => [i.code, i.subjectId, i.personId, i.params]);
            const differs = (subjectId: string, personId: string, entered: string, document: string) =>
                ['ENTRY_DISAGREES', subjectId, personId, { kind: 'attendance', entered, document }];
            const change = (kind: 'ARRIVAL' | 'DEPARTURE', item: number, personId = 'p3') => ({ ...departure, id: `${kind}${item}`, personId, kind,
                anchorKind: 'SUBJECT' as const, anchorAgendaItemIndex: null, anchorSubjectId: `s${item}`, timing: 'DURING' as const });
            const stated = (kind: 'ARRIVAL' | 'DEPARTURE', item: number, personId = 'p3') => ({ personId, kind, anchorKind: 'AGENDA_ITEM' as const, anchorAgendaItemIndex: item,
                anchorNonAgendaReason: null, anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'DURING' as const, rawText: 'όπως στη σελίδα' });

            it('keeps a member that the member list of a page omits, with the votes, and reports it once', () => {
                const out = derive({ statesPerDecisionAttendance: true }, { documents: [page(1, { presentIds: ['p1', 'p2'] })] });
                expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'PRESENT', 'PRESENT']);
                expect(votesOf(out, 'p3')).toEqual(['FOR', 'FOR', 'FOR']);
                expect(differences(out)).toEqual([differs('s1', 'p3', 'PRESENT', 'ABSENT')]);
                expect(out.issues[0]).toMatchObject({ decisionId: 'd1', source: 'manual' });
                // The rows of the item are the entry's, not a statement of the page.
                expect(out.attendance.find(a => a.subjectId === 's1' && a.personId === 'p3')?.origin).toBe('derived');
            });

            it('keeps a member that the roll call of a per-decision page has absent, and reports it once', () => {
                const out = derive({ presentListMeaning: 'per_decision' }, { documents: [page(1, { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: ['p3'] })] });
                expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'PRESENT', 'PRESENT']);
                expect(votesOf(out, 'p3')).toEqual(['FOR', 'FOR', 'FOR']);
                expect(differences(out)).toEqual([differs('s1', 'p3', 'PRESENT', 'ABSENT')]);
            });

            it('compares the first per-decision page with the attendance at its own item, not at the start', () => {
                const out = derive({ presentListMeaning: 'per_decision' }, { events: [change('DEPARTURE', 2)],
                    documents: [page(3, { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: ['p3'] })] });
                expect(differences(out)).toEqual([]);
            });

            it('keeps a member who left and came back present before the departure, on a body whose list is cumulative', () => {
                const out = derive({ presentListMeaning: 'cumulative' }, { events: [change('DEPARTURE', 2), change('ARRIVAL', 3)] });
                expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'ABSENT', 'PRESENT']);
                expect(differences(out)).toEqual([]);
            });

            it.each([
                ['opening', 'DEPARTURE', 's2', 'ABSENT'],
                ['opening', 'ARRIVAL', 's1', 'ABSENT'],
                ['cumulative', 'ARRIVAL', 's1', 'ABSENT'],
            ] as const)('on an %s body, a page that states an unentered %s at item 2 moves nothing, and is reported', (presentListMeaning, kind, subjectId, document) => {
                const out = derive({ presentListMeaning }, { documents: [page(1, { statedChanges: [stated(kind, 2)] })] });
                expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'PRESENT', 'PRESENT']);
                expect(differences(out)).toEqual([differs(subjectId, 'p3', 'PRESENT', document)]);
            });

            it('reports no difference for a page that states the change as the office entered it', () => {
                const out = derive({}, { events: [change('DEPARTURE', 2)], documents: [page(1, { statedChanges: [stated('DEPARTURE', 2)] })] });
                expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'ABSENT', 'ABSENT']);
                expect(differences(out)).toEqual([]);
            });

            it('reports only the entry difference where a page and the office state opposite changes at one item', () => {
                const out = derive({ statesPerDecisionAttendance: true }, { events: [change('DEPARTURE', 2)],
                    documents: [page(2, { presentIds: ['p1', 'p2', 'p3'], statedChanges: [stated('ARRIVAL', 2)] })] });
                expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'ABSENT', 'ABSENT']);
                expect(differences(out)).toEqual([differs('s1', 'p3', 'PRESENT', 'ABSENT'), differs('s2', 'p3', 'ABSENT', 'PRESENT')]);
            });

            it('still applies the list and the changes of the pages to a person the office did not name', () => {
                const out = derive({ statesPerDecisionAttendance: true }, { documents: [
                    page(1, { presentIds: ['p1', 'p2', 'p3', 'p4'], statedChanges: [stated('DEPARTURE', 2, 'p5')] }),
                    page(3, { presentIds: ['p1', 'p2', 'p3', 'p5'] }),
                ] });
                expect(statusOf(out, 'p4')).toEqual(['PRESENT', 'PRESENT', 'ABSENT']);
                expect(statusOf(out, 'p5')).toEqual(['ABSENT', 'ABSENT', 'PRESENT']);
                expect(out.issues.filter(i => i.code === 'ENTRY_DISAGREES')).toEqual([]);
            });

            it('says no doubt about the present list where only the office states an arrival', () => {
                const events = [change('DEPARTURE', 2), change('ARRIVAL', 3)];
                expect(differences(derive({ presentListMeaning: 'unknown' }, { events }))).toEqual([]);
                expect(derive({ presentListMeaning: 'unknown' }, { events, documents: [page(1, { statedChanges: [stated('ARRIVAL', 2, 'p5')] })] })
                    .issues.map(i => i.code)).toEqual(['PRESENCE_UNKNOWN', 'PRESENCE_UNKNOWN', 'PRESENCE_UNKNOWN']);
            });

            it.each([
                ['states the arrival', [stated('ARRIVAL', 2)]],
                ['only lists the member', []],
            ])('on a cumulative body, a member entered absent at the start with an arrival agrees with a page that %s', (_what, statedChanges) => {
                const out = derive({ presentListMeaning: 'cumulative' }, {
                    rollCall: [...manualRollCall.slice(0, 2), { personId: 'p3', status: 'ABSENT', source: 'manual' }], events: [change('ARRIVAL', 2)],
                    documents: [page(1, { rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: [], statedChanges })],
                });
                expect(statusOf(out, 'p3')).toEqual(['ABSENT', 'PRESENT', 'PRESENT']);
                expect(differences(out)).toEqual([]);
            });

            it('on a cumulative body, still reports a member the office has absent throughout and the pages list', () => {
                const out = derive({ presentListMeaning: 'cumulative' }, {
                    rollCall: [...manualRollCall.slice(0, 2), { personId: 'p3', status: 'ABSENT', source: 'manual' }],
                    documents: [page(1, { rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: [] })],
                });
                expect(differences(out)).toEqual([['ENTRY_DISAGREES', undefined, 'p3', { kind: 'rollCall', entered: 'ABSENT', document: 'PRESENT' }]]);
            });

            describe('on an item with a document and no entry, whose votes are the document\'s', () => {
                const p2Absent = [manualRollCall[0], { personId: 'p2', status: 'ABSENT' as const, source: 'manual' as const }];
                const forTwo = { FOR: 2 };

                it.each([
                    ['member list', { statesPerDecisionAttendance: true }, { presentIds: ['p1', 'p2'] }],
                    ['per-decision roll call', { presentListMeaning: 'per_decision' as const }, { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: ['p3'] }],
                ])('infers FOR for the members the %s of the page has present, and keeps the presence of the office', (_list, conventions, lists) => {
                    const out = derive(conventions, { entries: [], documents: [page(1, { ...lists, tally: forTwo })] });
                    expect(votesOf(out, 'p1')).toEqual(['FOR', undefined, undefined]);
                    expect(votesOf(out, 'p2')).toEqual(['FOR', undefined, undefined]);
                    expect(votesOf(out, 'p3')).toEqual([undefined, undefined, undefined]);
                    expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'PRESENT', 'PRESENT']);
                    expect(differences(out)).toEqual([differs('s1', 'p3', 'PRESENT', 'ABSENT')]);
                });

                it('keeps the vote of a member only the office has absent, and says only that the entry differs', () => {
                    const out = derive({ statesPerDecisionAttendance: true }, { entries: [], rollCall: p2Absent,
                        documents: [page(1, { presentIds: ['p1', 'p2'], voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })] });
                    expect(votesOf(out, 'p2')[0]).toBe('AGAINST');
                    expect(statusOf(out, 'p2')).toEqual(['ABSENT', 'ABSENT', 'ABSENT']);
                    expect(differences(out)).toEqual([differs('s1', 'p2', 'ABSENT', 'PRESENT')]);
                });

                it('says only that the entry differs also where the page has the voter present at the start', () => {
                    const out = derive({}, { entries: [], rollCall: p2Absent, documents: [page(1, { rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: [],
                        voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })] });
                    expect(votesOf(out, 'p2')[0]).toBe('AGAINST');
                    // Two facts: the start of the meeting, and the item whose vote the page names.
                    expect(differences(out)).toEqual([differs('s1', 'p2', 'ABSENT', 'PRESENT'), ['ENTRY_DISAGREES', undefined, 'p2', { kind: 'rollCall', entered: 'ABSENT', document: 'PRESENT' }]]);
                });

                describe('a vote that the page names for a member the office has absent there', () => {
                    const names = (i: number, over: Partial<DerivationInput['documents'][number]> = {}) =>
                        page(i, { voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }], ...over });
                    const allPresent = { rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: [] };
                    const left = [change('DEPARTURE', 2, 'p2')];

                    it.each([
                        ['left earlier, and the page has them present at the start', 3, { events: left }, allPresent],
                        ['left at the item before their return', 2, { events: [...left, change('ARRIVAL', 3, 'p2')] }, allPresent],
                        ['left earlier, and the page says nothing about presence', 3, { events: left }, {}],
                        ['was absent from the start, and the page says nothing about presence', 1, { rollCall: p2Absent }, {}],
                    ])('is kept and is one difference with the entry: the member %s', (_what, item, office, lists) => {
                        const out = derive({}, { entries: [], ...office, documents: [names(item, lists)] });
                        expect(votesOf(out, 'p2')[item - 1]).toBe('AGAINST');
                        expect(statusOf(out, 'p2')[item - 1]).toBe('ABSENT');
                        expect(differences(out)).toEqual([differs(`s${item}`, 'p2', 'ABSENT', 'PRESENT')]);
                        expect(out.issues[0]).toMatchObject({ decisionId: `d${item}`, source: 'manual' });
                    });

                    it('is one difference also where a list of the page has the member present', () => {
                        const out = derive({ statesPerDecisionAttendance: true }, { entries: [], events: left, documents: [names(3, { presentIds: ['p1', 'p2', 'p3'] })] });
                        expect(differences(out)).toEqual([differs('s3', 'p2', 'ABSENT', 'PRESENT')]);
                    });

                    it.each([
                        ['a departure that the pages state', { events: left }, [names(3, { ...allPresent, statedChanges: [stated('DEPARTURE', 2, 'p2')] })]],
                        ['the roll call of the page', { rollCall: p2Absent }, [names(1, { rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'] })]],
                        ['the roll call of the other pages', { rollCall: p2Absent }, [names(1), page(2, { rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'] })]],
                    ])('is a vote by an absent member where the documents have them absent too: %s', (_what, office, documents) => {
                        const out = derive({}, { entries: [], ...office, documents });
                        expect(out.issues.map(i => [i.code, i.personId])).toEqual([['VOTE_BY_ABSENT_MEMBER', 'p2']]);
                    });

                    it('is one difference between two arrivals that the pages state', () => {
                        const out = derive({}, { entries: [], rollCall: p2Absent, documents: [names(2, { statedChanges: [stated('ARRIVAL', 1, 'p2'), stated('ARRIVAL', 3, 'p2')] })] });
                        expect(differences(out).filter(([, subjectId]) => subjectId === 's2')).toEqual([differs('s2', 'p2', 'ABSENT', 'PRESENT')]);
                    });

                    it('is only a difference of votes on an item that the office entered', () => {
                        const out = derive({}, { events: left, documents: [names(3)] });
                        expect(out.issues.filter(i => i.personId === 'p2').map(i => i.params)).toEqual([{ kind: 'vote', entered: 'none', document: 'AGAINST' }]);
                    });
                });

                it.each([['too', p2Absent], ['and the office has them present', manualRollCall.slice(0, 2)]])(
                    'still reports a vote by a member the page itself has absent, %s', (_office, rollCall) => {
                        const out = derive({ statesPerDecisionAttendance: true }, { entries: [], rollCall, documents: [page(1, { presentIds: ['p1'],
                            rollCallPresentIds: ['p1'], rollCallAbsentIds: ['p2'], voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })] });
                        expect(out.issues.filter(i => i.code === 'VOTE_BY_ABSENT_MEMBER')).toEqual([expect.objectContaining({ subjectId: 's1', personId: 'p2' })]);
                    });

                it.each([['too', p2Absent, 'ABSENT', 'PRESENT'], ['and the office has them present', manualRollCall.slice(0, 2), 'PRESENT', 'ABSENT']] as const)(
                    'says only that the entry differs where no page prints a roll call, and the list of the page has its voter absent, %s', (_office, rollCall, entered, document) => {
                        // With no attendance of the office, these documents derive nothing: no check of a page can stand on them.
                        const out = derive({ statesPerDecisionAttendance: true }, { entries: [], rollCall: [...rollCall], documents: [page(1, { presentIds: ['p1'],
                            voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })] });
                        expect(votesOf(out, 'p2')[0]).toBe('AGAINST');
                        expect(differences(out)).toEqual([differs('s1', 'p2', entered, document)]);
                    });

                it('infers from the presence of the office where the page says nothing about the member', () => {
                    const out = derive({ statesPerDecisionAttendance: true }, { entries: [], documents: [page(1, { presentIds: ['p1', 'p2'] }), page(2)] });
                    expect(votesOf(out, 'p3')).toEqual([undefined, 'FOR', undefined]);
                });

                it.each([
                    ['opening', 'DEPARTURE', ['FOR', undefined, undefined], [{ FOR: 3 }, forTwo, forTwo]],
                    ['cumulative', 'ARRIVAL', [undefined, 'FOR', 'FOR'], [forTwo, { FOR: 3 }, { FOR: 3 }]],
                ] as const)('on an %s body, follows an unentered %s that the pages state to the last item', (presentListMeaning, kind, votes, tallies) => {
                    const out = derive({ presentListMeaning }, { entries: [], documents: [1, 2, 3].map(i => page(i, {
                        rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: [], statedChanges: [stated(kind, 2)], tally: tallies[i - 1] })) });
                    expect(votesOf(out, 'p3')).toEqual(votes);
                    expect(statusOf(out, 'p3')).toEqual(['PRESENT', 'PRESENT', 'PRESENT']);
                    expect(out.issues.map(i => i.code)).toEqual(['ENTRY_DISAGREES']);
                });

                it('orders two opposite page changes at one item from where the office has the member at the start', () => {
                    const out = derive({}, { entries: [], documents: [page(1), page(2)].map(d => ({ ...d, statedChanges: [stated('ARRIVAL', 2), stated('DEPARTURE', 2)] })) });
                    expect(votesOf(out, 'p3')).toEqual(['FOR', 'FOR', undefined]);
                });

                it('judges a cut list on whom the page has present, not on the office', () => {
                    // The page has p2 present at its top and names p2 ΚΑΤΑ, and its member list lost p2: the list is cut.
                    const out = derive({ presentListMeaning: 'per_decision', statesPerDecisionAttendance: true }, { entries: [], rollCall: p2Absent,
                        documents: [page(1, { rollCallPresentIds: ['p1', 'p2', 'p4'], rollCallAbsentIds: [], presentIds: ['p1'], voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })] });
                    expect(out.issues.map(i => i.code)).toEqual(['LIST_CUT', 'ENTRY_DISAGREES']);
                    expect([votesOf(out, 'p2')[0], votesOf(out, 'p4')[0]]).toEqual(['AGAINST', 'FOR']);
                });

                describe('the attendance that the votes use, against the attendance of the office', () => {
                    const atStart = { rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: [] };
                    const withoutP2 = { rollCallPresentIds: ['p1', 'p3'], rollCallAbsentIds: ['p2'] };
                    const p2Out: DerivationInput['rollCall'] = manualRollCall.map(r => (r.personId === 'p2' ? { ...r, status: 'ABSENT' as const } : r));
                    const leaves = (item: number) => ({ events: [change('DEPARTURE', item, 'p2')] });
                    const arrives = (item: number) => ({ rollCall: p2Out, events: [change('ARRIVAL', item, 'p2')] });
                    const run = (office: Partial<DerivationInput>, documents: DerivationInput['documents'], conventions: Partial<DecisionConventions> = {}) =>
                        derive(conventions, { entries: [], ...office, documents });
                    const allThree = (over: Partial<DerivationInput['documents'][number]>) => [1, 2, 3].map(i => page(i, over));

                    it.each([
                        ['a departure that no page states', leaves(3), allThree(atStart), 'ABSENT', 'PRESENT', 'FOR'],
                        ['an arrival that no page states', arrives(3), allThree(withoutP2), 'PRESENT', 'ABSENT', undefined],
                        ['a departure, where no page gives a roll call and the pages state an arrival', leaves(3), allThree({ statedChanges: [stated('ARRIVAL', 1, 'p2')] }), 'ABSENT', 'PRESENT', 'FOR'],
                    ] as const)('reports %s, and keeps the vote and the attendance', (_what, office, documents, entered, document, vote) => {
                        const out = run(office, [...documents]);
                        expect(votesOf(out, 'p2')[2]).toBe(vote);
                        expect(statusOf(out, 'p2')[2]).toBe(entered);
                        expect(differences(out)).toEqual([differs('s3', 'p2', entered, document)]);
                        expect(out.issues[0]).toMatchObject({ decisionId: 'd3', source: 'manual' });
                    });

                    it('reports one difference once, at the first item whose document has a vote', () => {
                        expect(differences(run(leaves(1), allThree(atStart)))).toEqual([differs('s1', 'p2', 'ABSENT', 'PRESENT')]);
                        expect(differences(run(leaves(1), [page(2, atStart), page(3, atStart)]))).toEqual([differs('s2', 'p2', 'ABSENT', 'PRESENT')]);
                        const noVote = { ...atStart, voteResultPhrase: null };
                        expect(differences(run(leaves(1), [page(1, noVote), page(2, atStart)]))).toEqual([differs('s2', 'p2', 'ABSENT', 'PRESENT')]);
                    });

                    it('reports a second difference of the same member after the two agreed', () => {
                        const events = [change('DEPARTURE', 1, 'p2'), change('ARRIVAL', 2, 'p2'), change('DEPARTURE', 3, 'p2')];
                        expect(differences(run({ events }, allThree(atStart)))).toEqual([differs('s1', 'p2', 'ABSENT', 'PRESENT'), differs('s3', 'p2', 'ABSENT', 'PRESENT')]);
                    });

                    it('reports a member whom the office has present and no roll call of the pages names: the member gets no vote', () => {
                        const out = run({}, allThree({ rollCallPresentIds: ['p1', 'p3'], rollCallAbsentIds: [] }));
                        expect(votesOf(out, 'p2')).toEqual([undefined, undefined, undefined]);
                        expect(differences(out)).toEqual([differs('s1', 'p2', 'PRESENT', 'ABSENT')]);
                    });

                    describe('on a page that names every voter', () => {
                        const names = (...personIds: string[]) => ({ namedVotes: personIds.map(personId => ({ personId, vote: 'FOR' as const })) });
                        const all = { namedVoters: 'all' as const };

                        it('gives no issue where the page leaves out the member who left', () => {
                            const out = run(leaves(3), [page(1, { ...atStart, ...names('p1', 'p2', 'p3') }), page(2, { ...atStart, ...names('p1', 'p2', 'p3') }), page(3, { ...atStart, ...names('p1', 'p3') })], all);
                            expect(votesOf(out, 'p2')).toEqual(['FOR', 'FOR', undefined]);
                            expect(statusOf(out, 'p2')).toEqual(['PRESENT', 'PRESENT', 'ABSENT']);
                            expect(differences(out)).toEqual([]);
                        });

                        it('gives no issue where the page names the vote of the member who arrived', () => {
                            const out = run(arrives(1), [page(1, { ...withoutP2, voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })]);
                            expect(votesOf(out, 'p2')[0]).toBe('AGAINST');
                            // The page contradicts itself, and that is the one issue.
                            expect(out.issues.map(i => i.code)).toEqual(['VOTE_BY_ABSENT_MEMBER']);
                        });

                        it('reports a member whom the office has present and the page does not name', () => {
                            const out = run(arrives(3), [1, 2, 3].map(i => page(i, { ...withoutP2, ...names('p1', 'p3') })), all);
                            expect(differences(out)).toEqual([differs('s3', 'p2', 'PRESENT', 'ABSENT')]);
                        });

                        it('reports the difference at the first item whose vote contradicts the office', () => {
                            const out = run(leaves(1), [page(1, { ...atStart, ...names('p1', 'p3'), voteResultPhrase: 'Κατά πλειοψηφία' }), page(2, atStart), page(3, atStart)], { namedVoters: 'all_when_split' });
                            expect(votesOf(out, 'p2')).toEqual([undefined, 'FOR', 'FOR']);
                            expect(differences(out)).toEqual([differs('s2', 'p2', 'ABSENT', 'PRESENT')]);
                        });
                    });

                    it('gives no second issue where the opening roll call, a list, a stated change or a named vote reports the difference', () => {
                        expect(differences(run({ rollCall: p2Out }, allThree(atStart)))).toEqual([['ENTRY_DISAGREES', undefined, 'p2', { kind: 'rollCall', entered: 'ABSENT', document: 'PRESENT' }]]);
                        // The list, the change and the vote are each at a later item than the first difference.
                        expect(differences(run(leaves(1), [page(1, atStart), page(2, { presentIds: ['p1', 'p2', 'p3'] })], { statesPerDecisionAttendance: true }))).toEqual([differs('s2', 'p2', 'ABSENT', 'PRESENT')]);
                        expect(differences(run(leaves(1), allThree({ ...atStart, statedChanges: [stated('DEPARTURE', 3, 'p2')] })))).toEqual([differs('s2', 'p2', 'ABSENT', 'PRESENT')]);
                        const named = page(3, { ...atStart, voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] });
                        expect(differences(run(leaves(1), [page(1, atStart), page(2, atStart), named]))).toEqual([differs('s3', 'p2', 'ABSENT', 'PRESENT')]);
                    });

                    it('gives no issue at an item that the office entered, or whose document is not read', () => {
                        expect(differences(run({ ...leaves(3), entries: unanimous }, allThree(atStart)))).toEqual([]);
                        expect(differences(run({ ...leaves(2), entries: unanimous.slice(1, 2) }, allThree(atStart)))).toEqual([differs('s3', 'p2', 'ABSENT', 'PRESENT')]);
                        expect(run(leaves(3), [page(1, atStart), page(3, { hasExtraction: false })]).issues.map(i => i.code)).toEqual(['UNREAD_DOCUMENT']);
                    });

                    it('gives no issue where the votes use the attendance of the office, or for a mayor who does not vote', () => {
                        expect(differences(run(leaves(3), allThree({})))).toEqual([]);
                        const mayor = { rollCall: [...manualRollCall, { personId: 'mayor', status: 'PRESENT' as const, source: 'manual' as const }] };
                        expect(differences(run(mayor, allThree(atStart)))).toEqual([]);
                    });
                });

                describe('derives the votes and the checks of the page as the documents alone give them', () => {
                    type Conventions = Partial<DecisionConventions>;
                    type Office = Pick<DerivationInput, 'rollCall' | 'events'>;
                    const absent: Office = { rollCall: p2Absent, events: [] };
                    const nobody: Office = { rollCall: [], events: [] };
                    const against = { voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' as const }] };
                    const atStart = { rollCallPresentIds: ['p1', 'p2', 'p3'], rollCallAbsentIds: [] };
                    const run = (conventions: Conventions, office: Office, documents: DerivationInput['documents']) => derive(conventions, { entries: [], ...office, documents });
                    const votesAt = (out: ReturnType<typeof derive>, subjectId: string) =>
                        out.votes.filter(v => v.subjectId === subjectId).map(v => `${v.personId} ${v.voteType} ${v.origin}`).sort();
                    /** The issues that a check of a page raises, without the ones that only a superadmin sees. */
                    const checks = (out: ReturnType<typeof derive>) => out.issues
                        .filter(i => ['VOTE_BY_ABSENT_MEMBER', 'LIST_CUT', 'TALLY_MISMATCH', 'NAMED_VOTERS_UNEXPECTED'].includes(i.code))
                        .map(i => JSON.stringify([i.code, i.subjectId, i.personId, i.params])).sort();

                    // Case 1: the reading lost p2 and p3 from the end of ΤΑ ΜΕΛΗ. Case 2: the opening list has p2, who arrives at item 3.
                    const cutList = [page(1, { ...atStart, ...against, presentIds: ['p1'] })];
                    const arrivesAfterVote = [page(2, { ...atStart, ...against, statedChanges: [stated('ARRIVAL', 3, 'p2')] })];

                    describe.each(['opening', 'cumulative', 'unknown'] as const)('on a body whose present list is %s', presentListMeaning => {
                        const conventions = { presentListMeaning, statesPerDecisionAttendance: true };

                        it('a list that the reading cut, with a lost voter whom the office has absent', () => {
                            const out = run(conventions, absent, cutList);
                            expect(out.issues.map(i => i.code).filter(code => code !== 'ENTRY_DISAGREES')).toEqual(['LIST_CUT']);
                            expect(votesAt(out, 's1')).toEqual(['p1 FOR inferred', 'p2 AGAINST stated', 'p3 FOR inferred']);
                            expect(differences(out)).toContainEqual(differs('s1', 'p2', 'ABSENT', 'PRESENT'));
                            expect(statusOf(out, 'p2')).toEqual(['ABSENT', 'ABSENT', 'ABSENT']);
                        });
                        it('control: the same cut list with no attendance of the office', () => {
                            const out = run(conventions, nobody, cutList);
                            expect(votesAt(out, 's1')).toEqual(['p1 FOR inferred', 'p2 AGAINST stated', 'p3 FOR inferred']);
                            expect(out.issues.map(i => i.code)).toEqual(['LIST_CUT']);
                        });
                    });

                    it('an opening list that has the voter, who arrives at a later item, while the office has them absent', () => {
                        const out = run({}, absent, arrivesAfterVote);
                        expect(votesAt(out, 's2')).toEqual(['p1 FOR inferred', 'p2 AGAINST stated', 'p3 FOR inferred']);
                        expect(out.issues.map(i => i.code)).not.toContain('VOTE_BY_ABSENT_MEMBER');
                        expect(differences(out)).toContainEqual(differs('s2', 'p2', 'ABSENT', 'PRESENT'));
                    });
                    it('control: the same opening list with no attendance of the office', () => {
                        const out = run({}, nobody, arrivesAfterVote);
                        expect(votesAt(out, 's2')).toEqual(['p1 FOR inferred', 'p2 AGAINST stated', 'p3 FOR inferred']);
                        expect(out.issues.map(i => i.code)).toEqual(['LATE_ARRIVAL_IN_OPENING_LIST']);
                    });

                    const { bodies } = JSON.parse(readFileSync('fixtures/body-conventions.json', 'utf-8')) as { bodies: { conventions: unknown }[] };
                    const shapes = [...new Set(bodies.map(({ conventions }) => {
                        const shape: Conventions = decisionConventionsSchema.parse(conventions);
                        delete shape.notes;
                        delete shape.provenance;
                        return JSON.stringify(shape);
                    }))].map(shape => JSON.parse(shape) as Conventions);

                    /** Every combination of what three pages can state about p2, with what the office can enter. */
                    function* meetings(): Generator<{ offices: Office[]; documents: DerivationInput['documents']; what: string }> {
                        const rollCalls = [null, [['p1', 'p2', 'p3'], []], [['p1', 'p3'], ['p2']], [['p1', 'p2'], []]] as const;
                        const lists = [null, ['p1'], ['p1', 'p3'], ['p1', 'p2', 'p3']];
                        const changes = [[], [stated('ARRIVAL', 3, 'p2')], [stated('DEPARTURE', 2, 'p2')], [stated('DEPARTURE', 1, 'p2'), stated('ARRIVAL', 3, 'p2')]];
                        const offices: Office[] = [absent, { rollCall: manualRollCall, events: [] }, { rollCall: manualRollCall, events: [change('DEPARTURE', 2, 'p2')] },
                            { rollCall: p2Absent, events: [change('ARRIVAL', 2, 'p2')] }];
                        const roll = (r: typeof rollCalls[number]) => ({ rollCallPresentIds: r && [...r[0]], rollCallAbsentIds: r && [...r[1]] });
                        for (const own of rollCalls) for (const others of rollCalls) for (const presentIds of lists) for (const statedChanges of changes) for (const tally of [null, { FOR: 2, AGAINST: 1 }]) {
                            const documents = [
                                page(1, { ...roll(others), statedChanges }),
                                page(2, { ...roll(own), ...against, presentIds, statedChanges, tally }),
                                page(3, { ...roll(others), ...against, statedChanges, tally }),
                            ];
                            yield { offices, documents, what: JSON.stringify({ own, others, presentIds, statedChanges, tally }) };
                        }
                    }

                    it.each(shapes.map(shape => [JSON.stringify(shape), shape] as const))('for the conventions %s', (_name, shape) => {
                        const votesByAbsent: string[] = [], otherChecks: string[] = [], votes: string[] = [], silent: string[] = [];
                        for (const { offices, documents, what } of meetings()) {
                            const alone = run(shape, nobody, documents);
                            const byDocuments = checks(alone);
                            // Where the pages resolve no roll call, the documents alone derive nothing: a cut list and the votes then show only with the office.
                            const resolved = alone.rollCall.length > 0;
                            offices.forEach((office, i) => {
                                const out = run(shape, office, documents);
                                const withOffice = checks(out);
                                const differ = [...withOffice.filter(c => !byDocuments.includes(c)), ...byDocuments.filter(c => !withOffice.includes(c))];
                                for (const c of differ) {
                                    if (c.includes('VOTE_BY_ABSENT_MEMBER')) votesByAbsent.push(`office ${i}, ${what}: ${c}`);
                                    else if (resolved || !c.includes('LIST_CUT')) otherChecks.push(`office ${i}, ${what}: ${c}`);
                                }
                                for (const { subjectId, personId, status } of out.attendance) {
                                    // Where the documents alone give the attendance, that is what the votes use; else a vote shows whom the votes have present.
                                    const votesUse = resolved ? alone.attendance.some(a => a.subjectId === subjectId && a.personId === personId && a.status === 'PRESENT')
                                        : out.votes.some(v => v.subjectId === subjectId && v.personId === personId);
                                    const inferred = out.votes.some(v => v.subjectId === subjectId && v.origin === 'inferred');
                                    // A vote that fits the attendance of the office contradicts nothing.
                                    const voted = out.votes.some(v => v.subjectId === subjectId && v.personId === personId);
                                    const contradicts = out.votes.some(v => v.subjectId === subjectId) && voted !== (status === 'PRESENT');
                                    if ((resolved || inferred) && contradicts && votesUse !== (status === 'PRESENT') && !out.issues.some(issue => issue.code === 'ENTRY_DISAGREES'
                                        && issue.personId === personId && 'entered' in issue.params && issue.params.entered === status)) silent.push(`office ${i}, ${what}: ${personId} at ${subjectId}`);
                                }
                                if (resolved && three.some(s => votesAt(out, s.id).join() !== votesAt(alone, s.id).join())) votes.push(`office ${i}, ${what}`);
                            });
                        }
                        expect(votesByAbsent.slice(0, 3)).toEqual([]);
                        expect(otherChecks.slice(0, 3)).toEqual([]);
                        expect(votes.slice(0, 3)).toEqual([]);
                        expect(silent.slice(0, 3)).toEqual([]);
                    });

                    it('a list that the reading cut, where the pages resolve no roll call', () => {
                        const out = run({ statesPerDecisionAttendance: true }, { rollCall: [...p2Absent, manualRollCall[2]], events: [] },
                            [...cutList, page(2, { rollCallPresentIds: ['p1'], rollCallAbsentIds: [] })]);
                        expect(out.rollCall).toEqual([]);
                        expect(votesAt(out, 's1')).toEqual(['p1 FOR inferred', 'p2 AGAINST stated', 'p3 FOR inferred']);
                        expect(out.issues.map(i => i.code)).toEqual(['LIST_CUT', 'ENTRY_DISAGREES']);
                    });

                    it('no difference between the printed count and the attendance of the office', () => {
                        // Neither page prints a roll call, and the count is for two members where the office has three.
                        const out = run({}, { rollCall: manualRollCall, events: [] }, [page(1, { tally: forTwo })]);
                        expect(out.issues).toEqual([]);
                    });
                });

                it('leaves the votes of an entered item of the same meeting on the presence of the office', () => {
                    const out = derive({ statesPerDecisionAttendance: true }, { entries: unanimous.slice(0, 1),
                        documents: [page(1, { presentIds: ['p1', 'p2'], tally: forTwo }), page(2, { presentIds: ['p1', 'p2'], tally: forTwo })] });
                    expect(votesOf(out, 'p3')).toEqual(['FOR', undefined, undefined]);
                    expect(differences(out)).toEqual([differs('s1', 'p3', 'PRESENT', 'ABSENT'), differs('s2', 'p3', 'PRESENT', 'ABSENT')]);
                });
            });
        });
    });
});
