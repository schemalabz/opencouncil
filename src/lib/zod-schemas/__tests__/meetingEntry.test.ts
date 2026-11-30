import { attendanceEntrySchema, itemEntrySchema, type ItemEntry } from '../meetingEntry';

const present = (personId: string) => ({ personId, status: 'PRESENT' as const });

describe('attendanceEntrySchema', () => {
    // MeetingAttendance has one row per person and source: a second one is a database error.
    it.each([
        ['the same status', present('p1')],
        ['a different status', { personId: 'p1', status: 'ABSENT' as const }],
        ['a space around the id', present(' p1 ')],
    ])('refuses one person twice in the roll call, with %s', (_, again) => {
        expect(attendanceEntrySchema.safeParse({ rollCall: [present('p1'), present('p2'), again], changes: [] }).success).toBe(false);
    });

    it('accepts a member who arrives and later departs', () => {
        const changes = [
            { personId: 'p1', kind: 'ARRIVAL' as const, subjectId: 's1' },
            { personId: 'p1', kind: 'DEPARTURE' as const, subjectId: 's2' },
        ];
        expect(attendanceEntrySchema.safeParse({ rollCall: [present('p1'), present('p2')], changes }).success).toBe(true);
    });
});

describe('itemEntrySchema', () => {
    const against = { kind: 'party' as const, partyId: 'k1', vote: 'AGAINST' as const };
    const abstain = { kind: 'person' as const, personId: 'p1', vote: 'ABSTAIN' as const };
    const entry = (over: Partial<ItemEntry> = {}): ItemEntry =>
        ({ subjectId: 's1', title: null, withdrawn: false, decisionNumber: '11/2026', summary: '', result: 'unanimous', picks: [], ...over });
    const accepts = (value: unknown) => itemEntrySchema.safeParse(value).success;

    it('trims the texts, and reads an empty one as none', () => {
        expect(itemEntrySchema.parse(entry({ subjectId: ' s1 ', title: '  ', decisionNumber: ' 11/2026 ', summary: ' ' })))
            .toMatchObject({ subjectId: 's1', title: null, decisionNumber: '11/2026', summary: null });
    });

    it.each([
        ['accepts a majority with a vote against', { result: 'majority', picks: [abstain, against] }, true],
        ['refuses a majority with no pick', { result: 'majority' }, false],
        ['refuses a majority with no vote against', { result: 'majority', picks: [abstain] }, false],
        ['accepts a unanimous result with no pick', {}, true],
        ['accepts a unanimous result with an abstention', { picks: [abstain] }, true],
        ['refuses a unanimous result with a vote against', { picks: [against] }, false],
        ['accepts no decision with no pick', { result: 'none' }, true],
        ['accepts a withdrawn item, whatever its result and picks', { withdrawn: true, result: 'majority' }, true],
    ] as const)('%s', (_, over, accepted) => {
        expect(accepts({ ...entry(), ...over })).toBe(accepted);
    });

    it.each([
        ['an empty subject id', { subjectId: ' ' }],
        ['a result that is not in the list', { result: 'rejected' }],
        ['a pick with the vote FOR, which the derivation writes', { picks: [{ ...abstain, vote: 'FOR' }] }],
        ['a party pick that names a person', { picks: [{ kind: 'party', personId: 'p1', vote: 'ABSTAIN' }] }],
        ['more than 200 picks', { picks: Array.from({ length: 201 }, () => abstain) }],
        ['a text over 5000 characters', { summary: 'α'.repeat(5001) }],
    ])('refuses %s', (_, over) => {
        expect(accepts({ ...entry(), ...over })).toBe(false);
    });
});
