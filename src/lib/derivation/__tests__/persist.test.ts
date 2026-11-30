const mockReadDerivationRows = jest.fn();
const mockReplaceDerivedRows = jest.fn();
const mockReplaceEntryVotes = jest.fn();
jest.mock('@/lib/db/derivationFacts', () => ({
    readDerivationRows: (...a: unknown[]) => mockReadDerivationRows(...a),
    replaceDerivedRows: (...a: unknown[]) => mockReplaceDerivedRows(...a),
    replaceEntryVotes: (...a: unknown[]) => mockReplaceEntryVotes(...a),
    meetingHasDocument: jest.fn().mockResolvedValue(true),
}));

import { derivationSkipIssue, hasNothingToDeriveFrom, deriveAndPersist } from '../persist';
import { deriveMeetingFacts } from '../deriveMeetingFacts';
import type { DerivationInput, DocumentFacts } from '../types';

/** A read page prints the roll call «p1 present» unless told otherwise; an unread one states nothing. */
const doc = (subjectId: string, hasExtraction: boolean, rollCallPresentIds: string[] | null = hasExtraction ? ['p1'] : null): DocumentFacts => ({
    subjectId, decisionId: `d-${subjectId}`, voteResultPhrase: 'Ομόφωνα', namedVotes: [], tally: null,
    presentIds: null, absentIds: null, rollCallPresentIds, rollCallAbsentIds: rollCallPresentIds ? [] : null, lists: { rollCallPresent: [], rollCallAbsent: [], decisionPresent: [] }, statedChanges: [], perVoteAbsences: [], nameMatches: null, unmatchedNames: [], incomplete: false, rollCallLayout: null, declaredItemNumber: null, declaredOutOfAgenda: null, mayorPresent: null,
    presidedById: null, presidedByName: null, actingSecretaryId: null, hasExtraction, statesBodyDecision: false, closingBlockCut: false, closingReadFailed: false,
});

const input = (overrides: Partial<DerivationInput> = {}): DerivationInput => ({
    cityId: 'c', meetingId: 'm', mayorPersonId: null, presidentPersonId: null, secretaryPersonId: null, bodyType: null, cityMayorPersonId: null,
    subjects: [
        { id: 's1', name: 'one', agendaItemIndex: 1, nonAgendaReason: null, decisionNumber: '10' },
        { id: 's2', name: 'two', agendaItemIndex: 2, nonAgendaReason: null, decisionNumber: '11' },
    ],
    // What other sources state; the pages' own roll call is resolved from `documents`.
    rollCall: [],
    events: [],
    documents: [doc('s1', true), doc('s2', true)],
    subjectIdsWithStoredVotes: [], entries: [], members: new Map(),
    conventions: null,
    ...overrides,
});

describe('derivationSkipIssue', () => {
    it('derives a meeting the office entered, with no document and an unread one', () => {
        const entry = (subjectId: string) => ({ subjectId, decisionId: `d-${subjectId}`, voteResultPhrase: 'Ομόφωνα', decisionNumber: '10', noDecision: false, picks: [] });
        const entered = input({
            documents: [doc('s1', false)], entries: [entry('s1'), entry('s2')], subjectIdsWithStoredVotes: ['s1'],
            rollCall: [{ personId: 'p1', status: 'PRESENT', source: 'manual' }],
        });
        expect(derivationSkipIssue(entered)).toBeNull();
    });

    it('derives when every document carries stored facts and a roll call exists', () => {
        expect(derivationSkipIssue(input())).toBeNull();
        expect(hasNothingToDeriveFrom(input())).toBe(false);
    });

    it('refuses the write when one document of a mixed meeting lacks stored facts', () => {
        // The incremental poll: one newly published document is extracted while
        // the rest were read before facts were stored.
        const skip = derivationSkipIssue(input({ documents: [doc('s1', false), doc('s2', true)], subjectIdsWithStoredVotes: ['s1'] }));
        expect(skip).toMatchObject({ code: 'NO_STORED_FACTS' });
        expect(skip!.params).toEqual({ missing: 1, total: 2 });
    });

    it('derives when the unread document has no rows to lose, and says which one is unread', () => {
        // Chania ΔΕ 16/6/2025: 15 of 16 read, the sixteenth never produced a row. Refusing kept fifteen readings off the page.
        const i = input({ documents: [doc('s1', false), doc('s2', true)] });
        expect(derivationSkipIssue(i)).toBeNull();
        expect(deriveMeetingFacts(i).issues).toEqual(expect.arrayContaining([
            expect.objectContaining({ code: 'UNREAD_DOCUMENT', subjectId: 's1', decisionId: 'd-s1' })]));
    });
    it('derives attendance for an unread document and no votes, so the rows it writes never refuse the next run', () => {
        // Its phrase alone, with no named dissenter, would make a contested decision unanimous; its attendance is the meeting's replay.
        const out = deriveMeetingFacts(input({ documents: [doc('s1', false), doc('s2', true)] }));
        expect(out.attendance.some(a => a.subjectId === 's1')).toBe(true);
        expect(out.votes.some(v => v.subjectId === 's1')).toBe(false);
        expect(out.votes.some(v => v.subjectId === 's2')).toBe(true);
    });

    it('refuses the write when no document carries stored facts', () => {
        expect(derivationSkipIssue(input({ documents: [doc('s1', false), doc('s2', false)] })))
            .toMatchObject({ code: 'NO_STORED_FACTS' });
    });

    it('refuses the write when no page prints a roll call and no other source states one', () => {
        expect(derivationSkipIssue(input({ documents: [doc('s1', true, null), doc('s2', true, null)] })))
            .toMatchObject({ code: 'NO_ROLL_CALL', params: { reason: 'noRollCall' } });
    });

    it('refuses the write when the pages print different roll calls and none has a majority', () => {
        expect(derivationSkipIssue(input({ documents: [doc('s1', true, ['p1']), doc('s2', true, ['p2'])] })))
            .toMatchObject({ code: 'NO_ROLL_CALL', params: { reason: 'noMajority' } });
    });

    it('derives from a roll call another source states when the pages print none', () => {
        const manual = [{ personId: 'p1', status: 'PRESENT' as const, source: 'manual' as const }];
        expect(derivationSkipIssue(input({ rollCall: manual, documents: [doc('s1', true, null), doc('s2', true, null)] }))).toBeNull();
    });

    it('refuses a meeting with no documents and no roll call', () => {
        expect(derivationSkipIssue(input({ documents: [] }))).toMatchObject({ code: 'NO_ROLL_CALL' });
    });
});

describe('deriveAndPersist', () => {
    const rows = (over: Partial<DerivationInput> = {}) => {
        const i = input(over);
        mockReadDerivationRows.mockResolvedValue({
            meeting: {
                dateTime: new Date('2026-01-01'),
                administrativeBody: { decisionConventions: null },
                subjects: i.subjects.map(s => {
                    // A document that carries stored facts is one a v4 read stored: an
                    // older reading states none, whatever JSON it left behind.
                    const stored = i.documents.find(d => d.subjectId === s.id && d.hasExtraction);
                    return {
                        id: s.id, name: s.name, agendaItemIndex: s.agendaItemIndex, nonAgendaReason: s.nonAgendaReason,
                        withdrawn: false, discussedIn: null,
                        decision: {
                            id: `d-${s.id}`, subjectId: s.id, decisionNumber: s.decisionNumber, voteResultPhrase: 'Ομόφωνα',
                            unmatchedNames: [], incomplete: false, mayorPresent: null,
                            extraction: stored ? { rollCall: { presentIds: stored.rollCallPresentIds ?? [], absentIds: stored.rollCallAbsentIds ?? [] } } : null,
                            extractorVersion: stored ? '4' : null,
                        },
                    };
                }),
            },
            linkedUtterances: [],
            rollCall: i.rollCall,
            events: i.events,
            people: [{ id: 'p1', roles: [] }],
            subjectIdsWithStoredVotes: i.subjectIdsWithStoredVotes,
        });
    };

    beforeEach(() => {
        mockReadDerivationRows.mockReset();
        mockReplaceDerivedRows.mockReset();
        mockReplaceEntryVotes.mockReset();
    });

    it('writes when the unread document has no rows to lose', async () => {
        rows({ documents: [doc('s1', false), doc('s2', true)] });
        const out = await deriveAndPersist('c', 'm');
        expect(mockReplaceDerivedRows).toHaveBeenCalledTimes(1);
        expect(out.issues.map(i => i.code)).toContain('UNREAD_DOCUMENT');
    });

    it('writes nothing when a document without stored facts holds rows the write would replace', async () => {
        rows({ documents: [doc('s1', false), doc('s2', true)], subjectIdsWithStoredVotes: ['s1'] });
        const out = await deriveAndPersist('c', 'm');
        expect(mockReplaceDerivedRows).not.toHaveBeenCalled();
        expect(mockReplaceEntryVotes).not.toHaveBeenCalled();
        expect(out.attendance).toEqual([]);
        expect(out.issues.map(i => i.code)).toEqual(['NO_STORED_FACTS']);
    });

    it('writes nothing when the roll call is empty', async () => {
        rows({ documents: [doc('s1', true, null), doc('s2', true, null)] });
        const out = await deriveAndPersist('c', 'm');
        expect(mockReplaceDerivedRows).not.toHaveBeenCalled();
        expect(mockReplaceEntryVotes).not.toHaveBeenCalled();
        expect(out.issues.map(i => i.code)).toEqual(['NO_ROLL_CALL']);
    });

    it('writes the derived rows, and the roll call the pages resolve, when the input is complete', async () => {
        rows();
        await deriveAndPersist('c', 'm', 'task-1');
        expect(mockReplaceDerivedRows).toHaveBeenCalledTimes(1);
        const [meeting, subjectIds, attendance, votes, rollCall, events, taskId] = mockReplaceDerivedRows.mock.calls[0];
        expect(meeting).toEqual({ cityId: 'c', meetingId: 'm' });
        expect(subjectIds).toEqual(['s1', 's2']);
        expect(attendance.length).toBeGreaterThan(0);
        expect(votes.length).toBeGreaterThan(0);
        expect(rollCall).toEqual([{ personId: 'p1', status: 'PRESENT' }]);
        expect(events).toEqual([]);
        expect(taskId).toBe('task-1');
    });
});
