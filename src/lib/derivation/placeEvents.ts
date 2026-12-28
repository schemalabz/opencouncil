import type { DataSource } from '@prisma/client';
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
