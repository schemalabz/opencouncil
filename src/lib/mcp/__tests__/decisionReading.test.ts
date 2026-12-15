import { readingFacts, sameRows } from '../decisionReading';

describe('readingFacts', () => {
    const extraction = {
        subjectId: 's1', excerpt: 'long text', references: 'long text', summary: 'two sentences', fromCache: true,
        diavgeiaTitle: 'Έγκριση', diavgeiaPublishDate: '2026-10-05', diavgeiaProtocolNumber: '116',
        presentMemberIds: ['p1'], absentMemberIds: ['p2'], absentForVoteIds: [], protocolNumber: '116',
        decisionNumber: '116/2026', subjectInfo: { number: 3, isOutOfAgenda: false }, incomplete: false,
        rollCall: { layout: 'present_and_absent', composition: [], present: ['Α. Αλφα'], absent: ['Β. Βήτα'], presentIds: ['p1'], absentIds: ['p2'] },
        decisionAttendance: { present: ['Α. Αλφα'], presentIds: ['p1'], rawText: 'ΤΑ ΜΕΛΗ' },
        voteResult: 'κατά πλειοψηφία', voteTally: { FOR: 1, AGAINST: 1, ABSTAIN: null, PRESENT: null },
        voteDetails: [{ personId: 'p2', name: 'Β. Βήτα', vote: 'AGAINST' }],
        attendanceChanges: [{ personId: 'p2', name: 'Β. Βήτα', type: 'arrival', rawText: 'προσήλθε ο κ. Βήτα' }],
        unmatchedMembers: ['Γ. Γάμμα'], nameMatches: [{ name: 'Α. Αλφα', personId: 'p1', method: 'token' }],
    };

    it('keeps what the page states and how the names matched, with the ids', () => {
        const stated = readingFacts(extraction);
        expect(stated).toMatchObject({
            decisionNumber: '116/2026', subjectInfo: { number: 3, isOutOfAgenda: false },
            rollCall: { present: ['Α. Αλφα'], presentIds: ['p1'], absentIds: ['p2'] },
            decisionAttendance: { rawText: 'ΤΑ ΜΕΛΗ' }, voteResult: 'κατά πλειοψηφία',
            voteDetails: [{ personId: 'p2', vote: 'AGAINST' }],
            attendanceChanges: [{ rawText: 'προσήλθε ο κ. Βήτα' }],
            unmatchedMembers: ['Γ. Γάμμα'], nameMatches: [{ method: 'token' }],
        });
    });

    it('leaves out the long texts, the copies of the document fields and the fields of task v3', () => {
        expect(Object.keys(readingFacts(extraction) ?? {}).sort()).toEqual([
            'attendanceChanges', 'decisionAttendance', 'decisionNumber', 'incomplete', 'nameMatches', 'rollCall',
            'subjectInfo', 'unmatchedMembers', 'voteDetails', 'voteResult', 'voteTally',
        ]);
    });

    it('passes a field that it does not know', () => {
        expect(readingFacts({ voteResult: null, closingBlock: { rawText: 'x' } })).toEqual({ voteResult: null, closingBlock: { rawText: 'x' } });
    });

    it.each([null, undefined, 'text', 3, ['a']])('answers null for %p, which is not a stored reading', value => {
        expect(readingFacts(value)).toBeNull();
    });
});

describe('sameRows', () => {
    const present = (personId: string) => ({ personId, value: 'PRESENT' });

    it('takes the same people with the same values as the same rows, in any order', () => {
        expect(sameRows([present('p1'), present('p2')], [present('p2'), present('p1')])).toBe(true);
        expect(sameRows([], [])).toBe(true);
    });

    it('sees a row that is missing, a row that is added and a value that changed', () => {
        expect(sameRows([present('p1'), present('p2')], [present('p1')])).toBe(false);
        expect(sameRows([present('p1')], [present('p1'), present('p2')])).toBe(false);
        expect(sameRows([present('p1')], [{ personId: 'p1', value: 'ABSENT' }])).toBe(false);
    });

    it('does not take a row that repeats for the row that is missing, on either side', () => {
        expect(sameRows([present('p1'), present('p1')], [present('p1'), present('p2')])).toBe(false);
        expect(sameRows([present('p1'), present('p2')], [present('p1'), present('p1')])).toBe(false);
    });

    it('takes no set with a row that repeats for the same rows, on either side', () => {
        expect(sameRows([present('p1'), present('p1')], [present('p1')])).toBe(false);
        expect(sameRows([present('p1')], [present('p1'), present('p1')])).toBe(false);
    });
});
