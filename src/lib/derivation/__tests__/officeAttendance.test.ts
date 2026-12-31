import type { AttendanceStatus } from '@prisma/client';
import { buildAttendanceChangesFromEvents } from '@/lib/minutes/builders';
import { officeMarks, officeStatusAtStart, placeOfficeChanges, rollCallAtStart, statusAtStart } from '../placeEvents';
import { replayAttendance } from '../replayAttendance';
import type { EventRow, OrderedSubject } from '../types';

/**
 * Every way in which one member can come and go around three items, against what
 * the office gets from it. Each case starts from what happened in the room, not
 * from a rule about the changes: where the member stood at the start, and up to
 * three changes at each item. The office types the changes in the order they
 * happened or in the opposite one, sets the mark at the start where the form
 * leaves it open, and then marks any set of the items withdrawn.
 */
const ITEMS = [0, 1, 2];
const flip = (s: AttendanceStatus): AttendanceStatus => (s === 'PRESENT' ? 'ABSENT' : 'PRESENT');

function inTheRoom(start: AttendanceStatus, counts: number[]) {
    let status = start;
    const changes: EventRow[] = [];
    const at = counts.map((count, item) => {
        for (let k = 0; k < count; k++) {
            status = flip(status);
            changes.push({
                id: `e${changes.length}`, personId: 'member', kind: status === 'PRESENT' ? 'ARRIVAL' : 'DEPARTURE', anchorKind: 'SUBJECT', anchorSubjectId: `s${item}`, timing: 'DURING',
                anchorAgendaItemIndex: null, anchorNonAgendaReason: null, anchorDecisionNumber: null, anchorPhase: null, rawText: '', reportingDocuments: 1, totalDocuments: 1, source: 'manual',
            });
        }
        return status;
    });
    return { changes, at };
}

const everyCount = [0, 1, 2, 3].flatMap(x => [0, 1, 2, 3].flatMap(y => [0, 1, 2, 3].map(z => [x, y, z])));

describe.each([['no item', []], ['item 1', [0]], ['item 2', [1]], ['item 3', [2]], ['items 1 and 2', [0, 1]], ['items 2 and 3', [1, 2]], ['items 1 and 3', [0, 2]]] as Array<[string, number[]]>)('with %s withdrawn', (_name, withdrawn) => {
    it.each(['PRESENT', 'ABSENT'] as const)('a member who was %s at the start has the attendance, and the sentences of the minutes, that the room had', start => {
        const items = ITEMS.map(i => ({ id: `s${i}`, withdrawn: withdrawn.includes(i) }));
        const subjects = items.filter(i => !i.withdrawn).map((i): OrderedSubject => ({ id: i.id, name: i.id, agendaItemIndex: Number(i.id.slice(1)) + 1, nonAgendaReason: null, decisionNumber: null }));
        const wrong = everyCount.flatMap(counts => [false, true].flatMap(reversed => {
            const { changes, at } = inTheRoom(start, counts);
            const typed = reversed ? [...changes].reverse() : changes;
            const inForm = statusAtStart(items.map(i => ({ ...i, withdrawn: false })), typed.map(e => ({ personId: e.personId, kind: e.kind, subjectId: e.anchorSubjectId }))).get('member');
            const saved = [{ personId: 'member', status: inForm ?? start, source: 'manual' as const }];

            const atStart = officeStatusAtStart(items, typed);
            const rollCall = rollCallAtStart(saved, atStart);
            const events = placeOfficeChanges(items, typed, officeMarks(rollCall, atStart));
            const { attendance } = replayAttendance({ subjects, rollCall, events, documents: [], conventions: null, mayorPersonId: null });
            const rows = subjects.map(s => attendance.find(a => a.subjectId === s.id)?.status);

            const { changes: printed } = buildAttendanceChangesFromEvents(events, subjects.map(s => ({ ...s, subjectId: s.id, attendance: null })), personId => ({ personId, name: personId, party: null, isPartyHead: false, partyLabel: null, role: null }), null);
            let status: AttendanceStatus | 'IMPOSSIBLE' = rollCall[0].status;
            const read = subjects.map(s => {
                for (const c of printed.filter(p => p.atSubject.id === s.id)) status = (c.type === 'arrival') === (status === 'ABSENT') ? (c.type === 'arrival' ? 'PRESENT' : 'ABSENT') : 'IMPOSSIBLE';
                return status;
            });
            const wanted = subjects.map(s => at[Number(s.id.slice(1))]);
            const got = { start: rollCall[0].status, rows, read };
            return JSON.stringify(got) === JSON.stringify({ start, rows: wanted, read: wanted }) ? [] : [{ counts, reversed, wanted, got }];
        }));
        expect(wrong).toEqual([]);
    });
});
