import type { TextResolver } from '@/i18n/catalogText';
import { voteCountsPhrase } from '@/lib/utils/votes';
import type { NamedVoteEntry } from './namedVotes';
import type { DecisionTableRow } from './rows';

/**
 * One block of the «Περίληψη - Ψηφοφορία» cell. An `aside` follows the text on
 * the same line, after a space, and carries its own punctuation. The `members`
 * of a vote are its bullets.
 */
export type ResultCellLine =
    | { kind: 'result' | 'summary'; text: string; aside: string | null }
    | { kind: 'vote'; text: string; members: string[] };

/**
 * The «Περίληψη - Ψηφοφορία» cell, as Zografou writes it: the result, then the
 * «Περίληψη» when there is one, then the members who did not vote FOR, one line
 * for each vote and one bullet for each party or member (issue 1029). The
 * counts stand in for the names where the table names nobody, so a majority
 * still says how it was reached. A summary read off the transcript keeps its
 * label, so nobody takes it for the decision's own text.
 *
 * The public panel and the DOCX both print these lines, so a reader finds the same content in each.
 *
 * @param withdrawnLabel The label of a withdrawn item, which depends on its register.
 * @translationNamespace decisionsTable
 */
export function resultCellLines(row: DecisionTableRow, t: TextResolver, withdrawnLabel: string): ResultCellLine[] {
    if (row.result === 'withdrawn') return [{ kind: 'result', text: withdrawnLabel, aside: null }];
    const counts = row.named.length === 0 && row.result !== 'unanimous' ? row.voteCounts : null;
    const lines: ResultCellLine[] = [{
        kind: 'result',
        text: t(`docx.result.${row.result}`),
        aside: counts ? `(${voteCountsPhrase(t, counts)})` : null,
    }];
    if (row.summary) {
        lines.push({ kind: 'summary', text: row.summary.text, aside: row.summary.source === 'discussion' ? `· ${t('fromDiscussion')}` : null });
    }
    for (const group of row.named) {
        const people = group.entries.reduce((n, e) => n + (e.kind === 'party' ? e.surnames.length : 1), 0);
        lines.push({ kind: 'vote', text: t(`docx.named.${group.vote}`, { count: people }), members: group.entries.map(entry => entryText(entry, t)) });
    }
    return lines;
}

/** @translationNamespace decisionsTable */
function entryText(entry: NamedVoteEntry, t: TextResolver): string {
    if (entry.kind === 'party') return t('docx.party', { party: entry.partyName, surnames: entry.surnames.join(', '), count: entry.surnames.length });
    return entry.partyName ? `${entry.name} (${entry.partyName})` : entry.name;
}
