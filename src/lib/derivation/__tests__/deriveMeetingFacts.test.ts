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
        // With no presence known, nothing shows that the page named every member.
        const noPresence = deriveMeetingFacts({ ...base, conventions, rollCall: [], documents: [rejection] });
        expect(noPresence.issues.filter(i => i.code === 'NAMED_VOTERS_UNEXPECTED').map(i => i.subjectId)).toEqual(['s1']);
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
                            voteResultPhrase: 'Κατά πλειοψηφία', namedVotes: [{ personId: 'p2', vote: 'AGAINST' }] })] });
                        expect(out.issues.filter(i => i.code === 'VOTE_BY_ABSENT_MEMBER')).toEqual([expect.objectContaining({ subjectId: 's1', personId: 'p2' })]);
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

                it('settles two opposite page changes at one item with the first one, as for any member', () => {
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
