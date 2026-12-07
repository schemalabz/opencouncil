import { deriveMeetingFacts } from '../deriveMeetingFacts';
import type { DerivationInput } from '../types';

const base: DerivationInput = {
    cityId: 'c', meetingId: 'm', mayorPersonId: 'mayor', presidentPersonId: null, secretaryPersonId: null, subjectIdsWithStoredVotes: [], entries: [],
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
            entries: [
                { subjectId: 's1', decisionId: 'd1', voteResultPhrase: 'Ομόφωνα', decisionNumber: '10', namedVotes: [{ personId: 'p2', vote: 'ABSTAIN' as const }] },
                { subjectId: 's2', decisionId: 'd2', voteResultPhrase: 'Κατά πλειοψηφία', decisionNumber: '11', namedVotes: [{ personId: 'p2', vote: 'AGAINST' as const }] },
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

        it('reports a roll call the pages state differently from the entry, and keeps the entry', () => {
            const page = { ...base.documents[0], rollCallPresentIds: ['p1', 'p2'], rollCallAbsentIds: ['p3'] };
            const out = deriveMeetingFacts({ ...entered, documents: [page] });
            expect(out.issues.filter(i => i.code === 'ENTRY_DISAGREES' && i.params.kind === 'rollCall')).toEqual([
                expect.objectContaining({ personId: 'p3', params: { kind: 'rollCall', entered: 'PRESENT', document: 'ABSENT' } }),
            ]);
            expect(out.attendance.find(a => a.subjectId === 's1' && a.personId === 'p3')?.status).toBe('PRESENT');
        });
    });
});
