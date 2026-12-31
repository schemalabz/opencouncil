import * as z from 'zod';

/**
 * What the council's office enters from its Draft Minutes (Πρόχειρο Πρακτικό,
 * issue 1029). The Server Actions in src/lib/actions/meetingEntry.ts parse every
 * argument with these schemas, because a browser can send anything.
 */

const id = z.string().trim().min(1);
export const subjectIdSchema = id;
/** A text the office may leave empty; empty means "none". */
const optionalText = z.string().trim().max(5000).transform(v => (v === '' ? null : v));

/** The votes other than FOR. FOR needs no entry: every present member not named votes FOR. */
export const ENTERED_VOTES = ['AGAINST', 'ABSTAIN', 'PRESENT', 'DID_NOT_VOTE'] as const;
export type EnteredVote = (typeof ENTERED_VOTES)[number];

/**
 * The result the office reads off its Draft Minutes. `none` is an item the body
 * took no decision on (announcements, a briefing). The πίνακας counts a
 * unanimous or a majority result from the votes.
 */
export const ENTRY_RESULTS = ['unanimous', 'majority', 'none'] as const;
export type EntryResult = (typeof ENTRY_RESULTS)[number];

/** A party or a member, with the vote the office names them with. */
export const entryPickSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('party'), partyId: id, vote: z.enum(ENTERED_VOTES) }),
    z.object({ kind: z.literal('person'), personId: id, vote: z.enum(ENTERED_VOTES) }),
]);
export type EntryPick = z.infer<typeof entryPickSchema>;

/** The picks as `Decision.entryPicks` holds them. An element that is not a pick is left out, so one bad value does not stop the page. */
export function parseEntryPicks(stored: unknown): EntryPick[] {
    return (Array.isArray(stored) ? stored : []).flatMap(value => {
        const parsed = entryPickSchema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
    });
}

export const itemEntrySchema = z.object({
    subjectId: id,
    /** The title as the office writes it; null keeps the title from the agenda. */
    title: optionalText.nullable(),
    withdrawn: z.boolean(),
    decisionNumber: optionalText,
    /** The «Περίληψη»: only when the title does not show what the body decided. */
    summary: optionalText,
    result: z.enum(ENTRY_RESULTS),
    picks: z.array(entryPickSchema).max(200),
}).superRefine((entry, ctx) => {
    // The form asks the same; a browser can send anything.
    if (entry.withdrawn) return;
    const against = entry.picks.some(pick => pick.vote === 'AGAINST');
    if (entry.result === 'majority' && !against) ctx.addIssue({ code: 'custom', path: ['picks'], message: 'A majority result names a vote against' });
    if (entry.result === 'unanimous' && against) ctx.addIssue({ code: 'custom', path: ['picks'], message: 'A unanimous result has no vote against' });
});
export type ItemEntry = z.input<typeof itemEntrySchema>;

export const rollCallEntrySchema = z.array(z.object({
    personId: id,
    status: z.enum(['PRESENT', 'ABSENT']),
})).max(500).refine(
    rows => new Set(rows.map(row => row.personId)).size === rows.length,
    { message: 'The roll call names a person once' },
);

/**
 * An arrival or a departure, at the item where it takes effect: an arrival makes
 * the member present from that item, a departure makes the member absent from it.
 */
export const attendanceChangeEntrySchema = z.object({
    personId: id,
    kind: z.enum(['ARRIVAL', 'DEPARTURE']),
    subjectId: id,
});

/** The attendance of a meeting as the office enters it: the opening roll call, and every arrival and departure. */
export const attendanceEntrySchema = z.object({
    rollCall: rollCallEntrySchema,
    changes: z.array(attendanceChangeEntrySchema).max(500),
});
export type AttendanceEntry = z.output<typeof attendanceEntrySchema>;
export type SavedItem = z.output<typeof itemEntrySchema>;

/** The title of an item saved alone: as long as `itemEntrySchema` allows, and never empty. */
export const itemTitleSchema = z.string().trim().min(1).max(5000);
export const outOfAgendaTitleSchema = z.string().trim().min(1).max(2000);
export const protocolNumberSchema = optionalText;
export const noOutOfAgendaItemsSchema = z.boolean();
