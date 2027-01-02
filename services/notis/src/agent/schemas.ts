import * as z from "zod";

/**
 * Canonical wire schemas for the agent's data shapes. The TypeScript types in
 * ./types derive from these via z.infer, and the API routes validate with
 * them — change a field here and the type, the validation and every consumer
 * follow. (The editorial pass keeps its own hand-built JSON schema for model
 * structured output, in the shape the API's structured-output field wants
 * rather than the shape zod produces.)
 */

export const WAKE_EVENT_TYPES = [
  "agenda_processed",
  "meeting_summarized",
  "user_message",
  "scheduled",
  "heartbeat",
] as const;

export const decisionEntrySchema = z.object({
  /** ISO timestamp of the wake's event (the world's timeline, not the wall clock). */
  at: z.string(),
  /** The wake trigger — or "system" for shell-side decisions made without a
   *  model run (a ΣΤΟΠ pre-step, a cap skip, a phone-gone unsubscribe).
   *  "enrollment" survives for replayed pre-refactor playground states. */
  event: z.enum([...WAKE_EVENT_TYPES, "enrollment", "system"]),
  decision: z.enum(["silence", "send", "error"]),
  rationale: z.string(),
  /** The wake rewrote the taste profile — future wakes must see their own memory changed. */
  profileRewritten: z.boolean().optional(),
  /** The wake unsubscribed the reader. */
  unsubscribed: z.boolean().optional(),
  /** The wake was cut at the token ceiling — this entry is not a decision. */
  truncated: z.boolean().optional(),
  /** Only a holding line reached the reader; the researched answer never did. */
  holdingOnly: z.boolean().optional(),
});

/**
 * A pinned place. The bare-string form is the PR 1 shape (free text only) and
 * stays valid so recorded fixtures and stored playground states replay
 * unchanged; new producers (the fanout view, the wizard) emit the object form
 * with coordinates so wake assembly can compute subject distances.
 */
export const preferenceLocationSchema = z.union([
  z.string(),
  z.object({
    text: z.string(),
    lng: z.number().optional(),
    lat: z.number().optional(),
  }),
]);

/**
 * The kind of the authority that a `City` of the main app is: a municipality
 * (δήμος) or a region (περιφέρεια). The views carry it since #994.
 */
export const authorityTypeSchema = z.enum(["municipality", "region"]);

export const cityPreferenceSchema = z.object({
  cityId: z.string(),
  cityName: z.string(),
  /** Absent on a state stored before the field: read it as a municipality. */
  authorityType: authorityTypeSchema.optional(),
  /** Greek topic labels, as MCP search accepts them. */
  topics: z.array(z.string()),
  /** Pinned streets/neighbourhoods. */
  locations: z.array(preferenceLocationSchema),
  /**
   * The bodies of the city the reader follows by name (#829), as the signup
   * offers them (a youth council). Their meetings are asked for, whatever
   * the topics and the places say. Absent on a state stored before the field.
   */
  bodies: z.array(z.string()).optional(),
});

/** One thing the agent owes the reader, as the prompt sees it. */
export const commitmentSchema = z.object({
  slug: z.string(),
  what: z.string(),
  /** When it was recorded: an ISO instant. The prompt renders the Athens day. */
  since: z.string(),
});

/**
 * Why a reader wants a person on the OpenCouncil team: they are unhappy with
 * Notis or OpenCouncil, they ask for a person, they need help with
 * OpenCouncil itself, or they say the record is wrong. The tool schema and
 * the panel labels follow this list. The database enums must match both
 * lists: the shell assigns the Prisma values to these types, so a drift
 * fails to compile.
 */
export const SUPPORT_REQUEST_KINDS = ["dissatisfaction", "contact", "help", "data_error"] as const;
export const SUPPORT_REQUEST_STATUSES = ["open", "withdrawn", "closed"] as const;
export const supportRequestKindSchema = z.enum(SUPPORT_REQUEST_KINDS);

/** The reader's latest support request, as the prompt sees it. */
export const supportRequestSchema = z.object({
  kind: supportRequestKindSchema,
  status: z.enum(SUPPORT_REQUEST_STATUSES),
  summary: z.string(),
  /** When it was filed: an ISO instant. The prompt renders the Athens day. */
  since: z.string(),
  /** When it was withdrawn or closed: an ISO instant. Absent while it is open. */
  endedAt: z.string().optional(),
});

/** One turn of the real WhatsApp thread — what actually reached the reader
 *  (sent/delivered/read outbound) and what they wrote (inbound). A failed
 *  message never appears, so the agent cannot mistake a stopped send for a
 *  delivered one. */
export const conversationMessageSchema = z.object({
  at: z.string(),
  from: z.enum(["reader", "notis"]),
  text: z.string(),
  /**
   * Set when the agent wrote this text for the reader and a rail stopped it
   * before it left. The proactive limit is the only rail that shows its work
   * this way — every other stopped send is simply absent. The prompt renders
   * it as NOT SENT, so the agent knows the reader has not heard this.
   */
  notSent: z.literal("proactive limit").optional(),
});

export const wakeStateSchema = z.object({
  user: z.object({
    name: z.string(),
    cities: z.array(cityPreferenceSchema),
  }),
  /** Free-text taste profile. Model-owned: rewritten wholesale via update_taste_profile. */
  profile: z.string(),
  /**
   * The real conversation, oldest first — the record of what this reader has
   * actually been told and what they wrote back. The production shell draws it
   * from the message table's own delivery status; simulation surfaces build
   * it themselves. There is no other copy of the message text.
   */
  conversation: z.array(conversationMessageSchema),
  /**
   * The agent's decision log, oldest first — one entry per wake: what
   * triggered it, send or silence, and why. Drawn from the wake records
   * (NotisWake) in production; the prompt receives the most recent
   * DECISION_WINDOW entries.
   */
  decisions: z.array(decisionEntrySchema),
  /**
   * What the agent owes this reader and has not delivered yet. Unlike the two
   * windows above, commitments never age out — they leave only when the agent
   * resolves them.
   *
   * Optional, not defaulted: fixtures, eval cases and exported states are cast
   * from JSON rather than parsed, so a default would never run for them and
   * the type would promise a field that is absent at runtime. Read sites
   * handle the absence, and the compiler now makes them.
   */
  commitments: z.array(commitmentSchema).optional(),
  /**
   * The reader's open support request, or else the one that ended in the
   * last 30 days, so that the agent knows what happened to it. An open
   * request never ages out. Optional, not defaulted, for the same reason as
   * commitments.
   */
  supportRequest: supportRequestSchema.optional(),
  /**
   * Everything that has aged out of both windows, folded into one running
   * narrative by the compaction pass. Absent until a reader has enough history
   * to compact.
   */
  memory: z.string().optional(),
  /**
   * How this wake's sends will leave, judged by the shell from the 24h reply
   * window at assembly time: inside it the words go out as written, outside
   * it each send_message becomes its own template card. The model is told,
   * so a cold push is written as one message. Absent on simulation surfaces.
   */
  deliveryMode: z.enum(["freeform", "template"]).optional(),
});

export const editorialSubjectSchema = z.object({
  subjectId: z.string(),
  name: z.string(),
  topicLabels: z.array(z.string()),
  discussionSeconds: z.number(),
  /** Each dimension scored 0–5 by the editorial pass. */
  scores: z.object({
    hyperlocal: z.number(),
    citywide: z.number(),
    contention: z.number(),
    novelty: z.number(),
    money: z.number(),
  }),
  /** One Greek line: why this score profile. */
  note: z.string(),
  /** Streets/squares/neighbourhoods named in the record. */
  locationHints: z.array(z.string()),
  /**
   * The subject's mapped location (geometry centroid), copied mechanically
   * from the MCP record — never model-written. Wake assembly uses it to
   * compute distances to the reader's pinned places.
   */
  location: z
    .object({
      text: z.string().nullish(),
      lng: z.number(),
      lat: z.number(),
    })
    .nullish(),
  /** The subject's opencouncil.gr page — carried so no-research sends never build links by hand. */
  url: z.string().optional(),
});

export const editorialBriefSchema = z.object({
  cityId: z.string(),
  meetingId: z.string(),
  generatedAt: z.string(),
  /** 1-2 Greek sentences: what mattered in this meeting. */
  headline: z.string(),
  /** The meeting's opencouncil.gr page. */
  meetingUrl: z.string().optional(),
  subjects: z.array(editorialSubjectSchema),
});

const meetingEventFields = {
  at: z.string(),
  cityId: z.string(),
  meetingId: z.string(),
  /**
   * The legacy stored name of the meeting, or null. A meeting without a kind
   * falls back to it; otherwise its title is derived from meetingKind,
   * urgent and sessionNumber. An event queued before the view carried the
   * facts holds the stored name here and has none of the facts.
   */
  meetingName: z.string().nullish(),
  /** The MeetingKind value, e.g. "ordinary"; null when the kind is not stated. */
  meetingKind: z.string().nullish(),
  /** The invitation convenes the meeting urgently («Έκτακτη»). */
  urgent: z.boolean().nullish(),
  sessionNumber: z.number().int().nullish(),
  meetingDate: z.string(),
  /** Which body is meeting (Δημοτικό Συμβούλιο, Επιτροπή, Κοινότητα...). */
  adminBody: z.string().nullable().optional(),
  /** Absent on an event queued before the field: read it as a municipality. */
  authorityType: authorityTypeSchema.optional(),
  brief: editorialBriefSchema,
};

export const wakeEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("agenda_processed"), ...meetingEventFields }),
  z.object({ type: z.literal("meeting_summarized"), ...meetingEventFields }),
  z.object({ type: z.literal("user_message"), at: z.string(), text: z.string() }),
  z.object({
    type: z.literal("scheduled"),
    at: z.string(),
    reason: z.string(),
    /** Why the schedule existed: a promised answer to a reader question
     *  ("reply") or a self-scheduled follow-up to proactive news
     *  ("proactive"). Absent in pre-PR-4 records — treated as "reply",
     *  which matches their history (the live lane was the only producer). */
    origin: z.enum(["reply", "proactive"]).optional(),
  }),
  z.object({ type: z.literal("heartbeat"), at: z.string() }),
]);

/** The wake-events array, everywhere one is parsed (queue items, absorb,
 *  panel projections) — one schema so a refinement lands once. */
export const wakeEventsSchema = z.array(wakeEventSchema);

/**
 * Which of a coalesced wake's events leads: the meatiest content wins the
 * template shell and the decision-log label, and user_message dominating keeps
 * every reactive invariant (freeform delivery, repair nudges) intact.
 */
export const EVENT_PRIORITY = [
  "user_message",
  "meeting_summarized",
  "agenda_processed",
  "scheduled",
  "heartbeat",
] as const;

export function primaryEvent<T extends { type: string }>(events: readonly T[]): T {
  if (events.length === 0) throw new Error("primaryEvent: empty events");
  let best = events[0];
  for (const event of events) {
    if (EVENT_PRIORITY.indexOf(event.type as (typeof EVENT_PRIORITY)[number])
      < EVENT_PRIORITY.indexOf(best.type as (typeof EVENT_PRIORITY)[number])) {
      best = event;
    }
  }
  return best;
}

export const effortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);
