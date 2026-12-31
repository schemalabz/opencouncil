import type { AttendanceStatus } from '@prisma/client';
import type { DecisionConventions } from '@/lib/decisionConventions';
import type { PlaceableEvent, PlacedEvent } from './placeEvents';

/**
 * The order of one member's changes that take effect at one subject. A member who
 * is out can only arrive, and a member who is in can only leave, so arrivals and
 * departures alternate. With the moment each one is pinned to (`PlacedEvent.window`)
 * that gives the order the documents do not print: Corfu ΔΣ 10/12/2026, a member
 * «συνδέθηκε» and «αποσυνδέθηκε», both «κατά τη συζήτηση του 3ου θέματος».
 */

/** What the order of the changes is read from. The form of the office has no more than this. */
export type DatedChange = Omit<PlacedEvent, 'event'> & { event: Pick<PlaceableEvent, 'kind' | 'anchorKind'> };

const after = (status: AttendanceStatus, e: DatedChange): AttendanceStatus | null =>
    (e.event.kind === 'ARRIVAL') === (status === 'ABSENT') ? (e.event.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT') : null;

/** One change stated through two kinds of anchor («item 3», «decision 103») at one moment is one change. */
function withoutRepeats<C extends DatedChange>(changes: C[]): C[] {
    const kept: C[] = [];
    for (const c of changes) {
        const repeats = kept.some(k => k.event.kind === c.event.kind && k.event.anchorKind !== c.event.anchorKind
            && k.window[0] <= c.window[1] && c.window[0] <= k.window[1]);
        if (!repeats) kept.push(c);
    }
    return kept;
}

/** The changes in an order that alternates from `status` and that their windows allow, or null when there is none. */
export function inOrder<C extends DatedChange>(status: AttendanceStatus, changes: C[], from = -Infinity): C[] | null {
    if (changes.length === 0) return [];
    const surplus = changes.reduce((n, c) => n + (c.event.kind === 'ARRIVAL' ? 1 : -1), 0);
    if (surplus !== 0 && surplus !== (status === 'ABSENT' ? 1 : -1)) return null;
    for (const c of changes) {
        const next = after(status, c);
        const at = Math.max(from, c.window[0]);
        if (next === null || at > c.window[1]) continue;
        const rest = inOrder(next, changes.filter(x => x !== c), at);
        if (rest) return [c, ...rest];
    }
    return null;
}

/**
 * The change that stands after all of one source's `changes` at one subject, for a
 * member who was `status` before them. `against` is a change that contradicts it:
 * no order of the changes agrees with `status`. The latest one then stands, and a
 * departure stands over an arrival at the same moment.
 */
export function lastChange<C extends DatedChange>(status: AttendanceStatus, changes: C[]): { last: C; against: C | null } {
    const distinct = withoutRepeats(changes);
    if (distinct.every(c => c.event.kind === distinct[0].event.kind)) return { last: distinct[0], against: null };
    const order = inOrder(status, distinct);
    if (order) return { last: order[order.length - 1], against: null };
    const last = distinct.reduce((x, y) => {
        const later = y.window[0] - x.window[0] || y.window[1] - x.window[1];
        return later > 0 || (later === 0 && y.event.kind === 'DEPARTURE' && x.event.kind === 'ARRIVAL') ? y : x;
    });
    return { last, against: distinct.find(c => c.event.kind !== last.event.kind)! };
}

/** One source's `changes` at one subject in the order they happened; where no order agrees with `status`, by their windows. */
export function inTimeOrder<C extends DatedChange>(status: AttendanceStatus, changes: C[]): C[] {
    return inOrder(status, changes) ?? [...changes].sort((x, y) => x.window[0] - y.window[0] || x.window[1] - y.window[1]);
}

/**
 * Where a member stood before their first change, as the changes alone say it: the
 * status from which more of them, subject by subject, have a possible order. Null
 * when both have as many: a member who left and came back at one subject, and a
 * member who came and left there, give the same changes.
 */
export function statusFromChanges(changes: DatedChange[]): AttendanceStatus | null {
    const indices = [...new Set(changes.map(c => c.effectAt))].sort((x, y) => x - y);
    const agrees = (start: AttendanceStatus): number => {
        let status = start;
        for (const [n, index] of indices.entries()) {
            const order = inOrder(status, withoutRepeats(changes.filter(c => c.effectAt === index)));
            if (!order) return n;
            status = order[order.length - 1].event.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
        }
        return indices.length;
    };
    const present = agrees('PRESENT'), absent = agrees('ABSENT');
    return present === absent ? null : present > absent ? 'PRESENT' : 'ABSENT';
}

/**
 * Where a member with `changes` stood when the session opened. `listed` is their
 * status in the roll call, if it names them. A cumulative present list holds the
 * late arrivals, so for a member with an arrival its PRESENT means "present at some
 * point" and their changes decide, as for a member the roll call does not name.
 * Where the changes do not settle it, ABSENT: nothing states that the member was there.
 */
export function openingStatus(listed: AttendanceStatus | undefined, meaning: DecisionConventions['presentListMeaning'], changes: PlacedEvent[]): AttendanceStatus {
    const saysNothing = listed === undefined
        || (meaning === 'cumulative' && listed === 'PRESENT' && changes.some(c => c.event.kind === 'ARRIVAL'));
    return saysNothing ? statusFromChanges(changes) ?? 'ABSENT' : listed;
}
