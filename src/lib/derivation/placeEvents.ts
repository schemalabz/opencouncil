import type { AttendanceEventKind, AttendanceStatus, DataSource } from '@prisma/client';
import { inOrder, inTimeOrder, lastChange, statusFromChanges, type DatedChange } from './orderChanges';
import type { EventRow, Issue, IssueParams, OrderedSubject } from './types';

/**
 * What placing an event reads off it. Narrower than `EventRow` so the minutes
 * can place the rows they hold (which carry no `source` of their own) through
 * this one implementation instead of a second copy of the rules.
 */
export type PlaceableEvent = Pick<EventRow,
    'personId' | 'kind' | 'anchorKind' | 'anchorAgendaItemIndex' | 'anchorNonAgendaReason'
    | 'anchorDecisionNumber' | 'anchorSubjectId' | 'anchorPhase' | 'timing' | 'rawText'
> & { source?: DataSource };

/**
 * `effectAt` is the first subject whose attendance the event changes. `window` is
 * when it happened, on that subject's own clock: the earliest and the latest of
 * `BEFORE_ITEM`, `DURING_ITEM` and `BEFORE_VOTE`.
 */
export interface PlacedEvent<E extends PlaceableEvent = EventRow> { event: E; effectAt: number; window: [number, number] }

const BEFORE_ITEM = 0, DURING_ITEM = 1, BEFORE_VOTE = 2;

/**
 * The first digit run of a decision number, which for «286/2026» is the 286 the
 * clerk counts by. A prefixed form like «Α 12/286/2026» therefore reads 12 —
 * accepted, because the prefix is stable within one body and the ordinals only
 * ever get compared to each other.
 */
export function decisionOrdinal(n: string | null | undefined): number | null {
    const m = n?.match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
}

/** 1-based position among the out-of-agenda subjects, which is what an OA anchor counts. */
function outOfAgendaOrdinals(subjects: OrderedSubject[]): Map<string, number> {
    const ordinals = new Map<string, number>();
    let n = 0;
    for (const s of subjects) if (s.nonAgendaReason === 'outOfAgenda') ordinals.set(s.id, ++n);
    return ordinals;
}

/**
 * «During X» takes effect at X for both kinds. A member who left during item N
 * was not there for its decision: where a body prints ΤΑ ΜΕΛΗ, the list leaves
 * them out of that item (six of eight bodies; the other two are one misread and
 * one dropped video call). Only «after X» takes effect at X+1.
 */
function afterOrAt(index: number, timing: PlaceableEvent['timing']): number {
    return timing === 'AFTER' ? index + 1 : index;
}

/** One subject of the discussion order, which keeps the withdrawn items. */
export interface DiscussedItem { id: string; withdrawn: boolean }

/** An arrival or a departure as the form of the office holds it. */
export interface EnteredChange { personId: string; kind: AttendanceEventKind; subjectId: string | null }

/** A change of the office at the item in `position`. The office gives the item and no moment in it. */
const officeChange = <E extends { kind: AttendanceEventKind }>(change: E, position: number) =>
    ({ change, event: { kind: change.kind, anchorKind: 'SUBJECT' }, effectAt: position, window: [DURING_ITEM, DURING_ITEM] }) satisfies DatedChange & { change: E };

/** The changes of each member that have an effect: those up to the last item that is not withdrawn. */
function changesInEffect(ordered: readonly DiscussedItem[], changes: readonly EnteredChange[]): Map<string, DatedChange[]> {
    const end = ordered.findLastIndex(s => !s.withdrawn) + 1;
    const positionOf = new Map(ordered.slice(0, end).map((s, i) => [s.id, i]));
    const changesOf = new Map<string, DatedChange[]>();
    for (const change of changes) {
        const position = change.subjectId === null ? undefined : positionOf.get(change.subjectId);
        if (position === undefined) continue;
        changesOf.set(change.personId, [...(changesOf.get(change.personId) ?? []), officeChange(change, position)]);
    }
    return changesOf;
}

/**
 * Whether each member with a change was present at the start, as the changes say it
 * (`statusFromChanges`): whoever arrived first was absent, and whoever left first was
 * there. "First" follows `ordered`, the discussion order with the withdrawn items in
 * it. An arrival and a departure at one item have no order between them, and then the
 * later changes can settle it: who left at item 2, came back at item 2 and left at
 * item 5 was there at the start.
 *
 * A member is not in the result when the changes do not settle it: the mark of the
 * office decides. A change after the last item that is not withdrawn has no effect,
 * so it does not count. The form of the office calls this too, so it shows the mark
 * that the derivation uses.
 */
export function statusAtStart(ordered: readonly DiscussedItem[], changes: readonly EnteredChange[]): Map<string, AttendanceStatus> {
    return new Map([...changesInEffect(ordered, changes)].flatMap(([personId, own]) => {
        // One change entered two times, with no opposite one at the item, is one change.
        const distinct = own.filter((c, i) => own.findIndex(x => x.effectAt === c.effectAt && x.event.kind === c.event.kind) === i
            || own.some(x => x.effectAt === c.effectAt && x.event.kind !== c.event.kind));
        const status = statusFromChanges(distinct);
        return status ? [[personId, status] as const] : [];
    }));
}

/**
 * The members whose changes do not settle the mark at the start (`statusAtStart`), with
 * the item of their first changes. They arrived and left at that item, and the changes
 * do not say which came first.
 */
export function openAtStart(ordered: readonly DiscussedItem[], changes: readonly EnteredChange[]): Map<string, string> {
    const settled = statusAtStart(ordered, changes);
    return new Map([...changesInEffect(ordered, changes)].flatMap(([personId, own]) => (
        settled.has(personId) ? [] : [[personId, ordered[Math.min(...own.map(c => c.effectAt))].id] as const])));
}

/**
 * The item that the changes at `subjectId` go to when that item is removed: the next one
 * in the discussion order, of those that `remaining` still has. Null after the last item.
 */
export function itemAfter(ordered: readonly DiscussedItem[], subjectId: string, remaining: readonly DiscussedItem[] = ordered): string | null {
    const at = ordered.findIndex(s => s.id === subjectId);
    if (at < 0) return null;
    return ordered.slice(at + 1).find(s => remaining.some(r => r.id === s.id))?.id ?? null;
}

/** A change that the office did not enter: its kind, and the item whose changes cannot follow without it. `first` when no change of the member comes before that item, so that the mark at the start is what contradicts them. */
export interface MissingChange { kind: AttendanceEventKind; subjectId: string; first: boolean }

/**
 * The members whose changes cannot all have happened, with the change that is
 * missing: who left at item 2 and left again at item 4 came back in between. The
 * derivation reads such changes one by one, so the member is out from item 2. Only
 * the office knows where the missing change goes. `atStart` holds the mark of each member.
 * A change that has no effect does not count.
 */
export function missingChanges(
    ordered: readonly DiscussedItem[], changes: readonly EnteredChange[], atStart: ReadonlyMap<string, AttendanceStatus>,
): Map<string, MissingChange> {
    const changesOf = changesInEffect(ordered, changes);
    const missing = new Map<string, MissingChange>();
    for (const [personId, mark] of atStart) {
        const own = changesOf.get(personId) ?? [];
        let status = mark;
        for (const [n, item] of [...new Set(own.map(c => c.effectAt))].sort((x, y) => x - y).entries()) {
            const here = own.filter(c => c.effectAt === item);
            const order = inOrder(status, here);
            if (!order) {
                const arrivals = here.filter(c => c.event.kind === 'ARRIVAL').length;
                missing.set(personId, { kind: arrivals > here.length - arrivals ? 'DEPARTURE' : 'ARRIVAL', subjectId: ordered[item].id, first: n === 0 });
                break;
            }
            status = order[order.length - 1].event.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
        }
    }
    return missing;
}

/** `statusAtStart` of the changes that the office entered, among the events of every source. Read before `placeOfficeChanges`, which loses the order of the withdrawn items. */
export function officeStatusAtStart(ordered: readonly DiscussedItem[], events: readonly PlaceableEvent[]): Map<string, AttendanceStatus> {
    return statusAtStart(ordered, events.filter(e => e.source === 'manual' && e.anchorKind === 'SUBJECT')
        .map(e => ({ personId: e.personId, kind: e.kind, subjectId: e.anchorSubjectId })));
}

/** The roll call with the office's rows at the status that `officeStatusAtStart` gives. The rows of the documents stay. */
export function rollCallAtStart<R extends { personId: string; status: AttendanceStatus; source: DataSource }>(rollCall: readonly R[], atStart: ReadonlyMap<string, AttendanceStatus>): R[] {
    return rollCall.map(r => (r.source === 'manual' ? { ...r, status: atStart.get(r.personId) ?? r.status } : r));
}

/** Where each member of the office's entry stood at the start: the marks of `rollCallAtStart`, and the members with a change and no mark. */
export function officeMarks(rollCall: ReadonlyArray<{ personId: string; status: AttendanceStatus; source: DataSource }>, atStart: ReadonlyMap<string, AttendanceStatus>): Map<string, AttendanceStatus> {
    return new Map([...atStart, ...rollCall.filter(r => r.source === 'manual').map(r => [r.personId, r.status] as const)]);
}

/**
 * The changes of the office at the items where they take effect: each one that the
 * office anchored to a withdrawn item goes to the next item that is not withdrawn. `ordered` is the discussion order with
 * the withdrawn items in it, which `placeEvents` does not see, and `atStart` holds
 * where each member of the office's entry stood at the start (`rollCallAtStart`). A
 * change with no such item after it goes to the end of the session, where it has no
 * effect.
 *
 * A move can bring changes of one member from two items to one item. What stands
 * there is their sum: the last change, when the member is on the other side after
 * all of them, and no change when the member is where they were, as a member who
 * left at withdrawn item 2 and came back at item 3.
 *
 * The changes of one member come out in the order they happened, whatever the order
 * in which the office typed them: the note of the mayor prints them one after the other.
 */
export function placeOfficeChanges<E extends PlaceableEvent>(
    ordered: readonly DiscussedItem[], events: E[], atStart: ReadonlyMap<string, AttendanceStatus>,
): E[] {
    const positionOf = new Map(ordered.map((s, i) => [s.id, i]));
    const changesOf = new Map<string, ReturnType<typeof officeChange<E>>[]>();
    for (const e of events) {
        const from = e.source === 'manual' && e.anchorKind === 'SUBJECT' && e.anchorSubjectId !== null ? positionOf.get(e.anchorSubjectId) : undefined;
        if (from !== undefined) changesOf.set(e.personId, [...(changesOf.get(e.personId) ?? []), officeChange(e, from)]);
    }
    const moved = new Map<E, E>();
    /** Each change's place in the list, given to the changes of the same member in time order. */
    const inPlaceOf = new Map<E, E>();
    for (const [personId, changes] of changesOf) {
        let status = atStart.get(personId) ?? 'ABSENT';
        const happened: E[] = [];
        const items = [...new Set(changes.map(c => c.effectAt))].sort((x, y) => x - y);
        const targetOf = (item: number) => ordered.findIndex((s, i) => i >= item && !s.withdrawn);
        for (const target of new Set(items.map(targetOf))) {
            const before = status;
            const from = items.filter(item => targetOf(item) === target);
            let last = changes[0];
            for (const item of from) {
                happened.push(...inTimeOrder(status, changes.filter(c => c.effectAt === item)).map(c => c.change));
                last = lastChange(status, changes.filter(c => c.effectAt === item)).last;
                status = last.event.kind === 'ARRIVAL' ? 'PRESENT' : 'ABSENT';
            }
            if (from.length === 1 && from[0] === target) continue;
            for (const c of changes.filter(c => from.includes(c.effectAt))) {
                moved.set(c.change, target >= 0 && c === last && status !== before
                    ? { ...c.change, anchorSubjectId: ordered[target].id, timing: 'DURING' }
                    : { ...c.change, anchorKind: 'SESSION_END', anchorSubjectId: null, timing: null });
            }
        }
        changes.forEach((c, i) => inPlaceOf.set(c.change, happened[i]));
    }
    return events.map(e => inPlaceOf.get(e) ?? e).map(e => moved.get(e) ?? e);
}

/**
 * When an event on a subject happened (`PlacedEvent.window`). «After item 2» is before
 * item 3 starts. «Before item 3» can be before the item or before its vote (Vrilissia
 * ΔΣ 21/10/2026: «αποχώρησε πριν την ψήφιση του 3ου θέματος», after an arrival during
 * it).
 */
function windowOf(e: PlaceableEvent): [number, number] {
    if (e.timing === 'AFTER') return [BEFORE_ITEM, BEFORE_ITEM];
    if (e.timing === 'DURING') return [DURING_ITEM, DURING_ITEM];
    return [BEFORE_ITEM, BEFORE_VOTE];
}

/**
 * Where each stored event takes effect in the transcript order: the index of the
 * first subject whose attendance it changes. `subjects.length` means "after the
 * last subject" (no effect). Unplaceable events become issues, not rows; an event
 * placed by an assumption is placed and carries an issue that states it.
 */
export function placeEvents<E extends PlaceableEvent>(subjects: OrderedSubject[], events: E[]): { placed: PlacedEvent<E>[]; issues: Issue[] } {
    const placed: PlacedEvent<E>[] = [];
    const issues: Issue[] = [];
    const unplaceable = (e: E, reason: IssueParams['UNPLACEABLE_ANCHOR']['reason'], detail = '') => issues.push({
        code: 'UNPLACEABLE_ANCHOR', personId: e.personId, source: e.source ?? null, rawText: e.rawText,
        params: { kind: e.kind, reason, detail },
    });

    const oaOrdinal = outOfAgendaOrdinals(subjects);

    for (const e of events) {
        let index = -1;
        let window = windowOf(e);
        switch (e.anchorKind) {
            case 'AGENDA_ITEM': {
                const oa = e.anchorNonAgendaReason === 'outOfAgenda';
                // Subject.agendaItemIndex is null for non-agenda subjects, so an
                // out-of-agenda anchor is matched against the OA ordinal instead.
                if (e.anchorAgendaItemIndex == null) { unplaceable(e, 'noAgendaItem'); continue; }
                index = oa
                    ? subjects.findIndex(s => s.nonAgendaReason === 'outOfAgenda' && oaOrdinal.get(s.id) === e.anchorAgendaItemIndex)
                    : subjects.findIndex(s => s.nonAgendaReason !== 'outOfAgenda' && s.agendaItemIndex === e.anchorAgendaItemIndex);
                if (index < 0) { unplaceable(e, 'noSuchAgendaItem', `${oa ? 'OA' : '#'}${e.anchorAgendaItemIndex}`); continue; }
                index = afterOrAt(index, e.timing);
                break;
            }
            case 'SUBJECT': {
                index = subjects.findIndex(s => s.id === e.anchorSubjectId);
                if (index < 0) { unplaceable(e, 'noSuchSubject', e.anchorSubjectId ?? ''); continue; }
                index = afterOrAt(index, e.timing);
                break;
            }
            case 'DECISION_NUMBER': {
                const n = decisionOrdinal(e.anchorDecisionNumber);
                if (n == null) { unplaceable(e, 'decisionNumberNoDigits', e.anchorDecisionNumber ?? ''); continue; }
                if (!subjects.some(s => decisionOrdinal(s.decisionNumber) != null)) { unplaceable(e, 'noDecisionNumbers'); continue; }
                // The decision's own subject first: the discussion order can put a higher number before it.
                index = subjects.findIndex(s => decisionOrdinal(s.decisionNumber) === n);
                if (index < 0) index = subjects.findIndex(s => { const o = decisionOrdinal(s.decisionNumber); return o != null && o >= n; });
                if (index < 0) {
                    // Past every printed decision: "after" that is after the last
                    // subject (no effect), not a data problem. Anything else is.
                    if (e.timing !== 'AFTER') { unplaceable(e, 'decisionNumberBeyond', String(n)); continue; }
                    index = subjects.length;
                    break;
                }
                if (decisionOrdinal(subjects[index].decisionNumber) === n) index = afterOrAt(index, e.timing);
                // No subject has this decision: during it and after it are both before the next one.
                else window = [BEFORE_ITEM, BEFORE_ITEM];
                break;
            }
            case 'PHASE': {
                const inPhase = (s: OrderedSubject) => s.nonAgendaReason === (e.anchorPhase === 'OUT_OF_AGENDA' ? 'outOfAgenda' : 'beforeAgenda');
                // «After» a phase is after its last subject. Not after the vote that takes an item as urgent: that vote is
                // before the item's own (Athens nov5_2026, «μετά από την ψηφοφορία του εκτός Η/Δ θέματος που αφορά την
                // έγκριση του κατεπείγοντος προσήλθε…», and the page counts the member's vote on the item).
                const lastInPhase = subjects.findLastIndex(inPhase);
                if (e.timing === 'AFTER' && lastInPhase >= 0 && !/κατεπ[εέ][ιί]γ/i.test(e.rawText)) { index = lastInPhase + 1; break; }
                if (e.anchorPhase === 'OUT_OF_AGENDA') {
                    index = subjects.findIndex(s => s.nonAgendaReason === 'outOfAgenda');
                    if (index < 0) {
                        // The out-of-agenda items are discussed before the agenda, so a
                        // meeting that stored none of them still had them before its
                        // first subject: Athens ΔΣ jan14_2026, «Προσήλθε κατά τη συζήτηση
                        // των εκτός ημερήσιας διάταξης θεμάτων ο κ. Ευγ. Κολλάτος», who
                        // votes on item 2. The note shows the back office the assumption.
                        index = 0;
                        issues.push({ code: 'OUT_OF_AGENDA_PLACED_FIRST', subjectId: subjects[0]?.id, personId: e.personId,
                            source: e.source ?? null, rawText: e.rawText, params: { kind: e.kind } });
                    }
                } else index = 0;
                // A phase holds several items, so only an event on one of them can be during an item.
                window = [BEFORE_ITEM, subjects[index] && inPhase(subjects[index]) ? BEFORE_VOTE : BEFORE_ITEM];
                break;
            }
            case 'SESSION_START': index = 0; break;
            case 'SESSION_END': index = subjects.length; break;
        }
        placed.push({ event: e, effectAt: index, window });
    }
    return { placed, issues };
}
