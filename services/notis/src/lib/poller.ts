import type {
  FanoutTargetRow,
  MeetingEventRow,
  PrismaClient as MainViewsClient,
} from "../../generated/main-client";
import type { Prisma, PrismaClient } from "../../generated/client";
import { isUniqueViolation } from "@opencouncil/db/errors";
import { normalizeMobilePhone } from "@opencouncil/ui/lib/phone";
// What is news: one rule for WhatsApp here and for the app's email notifications.
import {
  classifyEvent,
  EVENT_LOOKBACK_MS,
  STALE_MEETING_MS,
  type EventDisposition,
} from "@opencouncil/ui/lib/meeting-news";
import { editorialPass } from "@/agent/editorialPass";
import { seedProfileFromPreferences } from "@/agent/profileSeed";
import {
  type EnrollmentOrigin,
  type TemplateName,
  currentTemplate,
  introTemplateFor,
  renderTemplate,
} from "@/agent/templates";
import { AuthorityType, EditorialBrief, WakeEvent } from "@/agent/types";
import { env } from "@/env.mjs";
import { clampToActiveHours, isQuietHour } from "./active-hours";
import { alert as sendAlert } from "./alert";
import { BirdLike, realBird } from "./bird";
import { hasNotisDb, notisDb } from "./db";
import { buildDeps } from "./deps";
import { isHeldForMarketing } from "./enrollment";
import { authorityTypeOf, toCityPreferences, followedBodyIds } from "./fanout";
import { hasMainDb, mainDb } from "./main-db";
import { normalizePhone } from "./phone";
import { deliverPendingMessage } from "./queue";
import { enqueueBatchWake } from "./queue-core";
import { markUnsubscribed, recordSystemDecision } from "./subscription";
import {
  POLLER_STATUS_KEY,
  futureSummaryAlertKey,
  getProactiveSettings,
  hasSetting,
  putSetting,
} from "./settings";

/** How long a meeting event waits before its wake, so that sibling meetings
 *  of the same city (summarized minutes apart) coalesce into one wake. */
export const MEETING_SETTLE_MS = 45 * 60_000;

/**
 * The poller — every link between OpenCouncil and notis is a pull from
 * here (PRD §4): enrollments, subscription reconciliation, scheduled-wake
 * firing, and meeting-event fan-out. OpenCouncil's runtime never calls
 * notis; an hour of downtime just means catching up on the next tick.
 *
 * It runs every two minutes (POLLER_INTERVAL_MS in instrumentation.ts).
 * Enrollment happens here and nowhere else, so that interval is what a new
 * reader waits for their first message, and every per-tick ceiling below is
 * a rate.
 *
 * Ownership (schema.prisma): notis owns subscription state. This code
 * refreshes phones and unsubscribes when a phone is GONE; it never
 * re-activates anyone — that is the subscriptions API's job, on the
 * reader's explicit action. notifyByPhone gates enrollment and the
 * proactive audience; it never unsubscribes.
 *
 * Greece-only launch: the Athens quiet-hours clamp is hardcoded. When a
 * second realm ships, timezone (and the MCP origin) come from the meeting
 * and subscription rows — both views already carry them.
 */

export interface PollerDeps {
  db?: PrismaClient;
  main?: MainViewsClient;
  bird?: BirdLike;
  alert?: (message: string) => Promise<void>;
  now?: () => Date;
  rng?: () => number;
  editorial?: (
    cityId: string,
    meetingId: string,
    phase: "agenda" | "summary",
    authorityType: AuthorityType,
  ) => Promise<{ brief: EditorialBrief; costUsd: number }>;
}

const defaultAlert = (message: string) => sendAlert("infra", "poller", message, "📡");

export interface PollerResult {
  ran: boolean;
  reason?: string;
  enrolled: number;
  introsSent: number;
  /** Readers not enrolled because their phone cannot receive WhatsApp, or
   *  already belongs to another active subscription, or Meta would refuse
   *  their intro shell. They retry every tick. */
  enrollmentHeld: number;
  /** Readers whose turn has not come: beyond this tick's ceiling, or waiting
   *  because the intro shell has no Bird project id yet. */
  enrollmentDeferred: number;
  phonesRefreshed: number;
  phoneGoneUnsubscribed: number;
  scheduledFired: number;
  eventsProcessed: number;
  wakesEnqueued: number;
  /** Events consumed without a wake because the meeting itself is old news. */
  staleConsumed: number;
  /** Agenda events consumed without a wake because the meeting already happened. */
  lateAgendaConsumed: number;
  /** Summarize events held back because the meeting is still dated in the future. */
  futureSummaryHeld: number;
  /** Events whose meeting still held no subjects to rank once it had settled
   *  — consumed with an alarm, nobody woken. */
  emptyBriefConsumed: number;
  /** Events whose fan-out transaction failed — alarmed, nothing recorded,
   *  retried on a later tick. */
  fanoutFailed: number;
  editorialCostUsd: number;
}

/** Editorial spend ceiling per tick (~$0.60); the backlog drains across
 *  ticks instead of one expensive burst. */
export const MAX_EVENTS_PER_TICK = 4;
/**
 * Intros one tick may send. Enrollment sends inline, so without a ceiling one
 * tick spends the whole waiting audience against the WhatsApp rate limits in
 * a single burst, and holds the tick lock while it does — the phases after it
 * are skipped and the next ticks are dropped. Eight per two-minute tick is a
 * ceiling of 8 × 30 × 14 = 3,360 a day across the active hours (09:00–23:00),
 * against 1,344 at the old five-minute interval. That is far above any signup
 * rate we have seen, and it keeps a launch cohort paced rather than spending
 * it in one burst — but it is a ceiling to re-check against the number's own
 * WhatsApp messaging tier, which is lower than this on the first two rungs.
 */
export const MAX_ENROLLMENTS_PER_TICK = 8;
/**
 * How long a meeting with no subjects is left alone before it counts as
 * genuinely empty. A task marks itself succeeded before it finishes writing
 * its subjects, and the event feed reads that status, so an event can arrive
 * ahead of the rows it describes. Generous against the summarize task, whose
 * own comment budgets its transaction at under ten seconds.
 */
export const EMPTY_BRIEF_SETTLE_MS = 5 * 60_000;

/** Budget for the meeting fan-out transaction, which grows with the audience.
 *  Well above the queue's 30s persist budget because this one loops over every
 *  subscriber of a meeting; see the call site in processMeetingEvents. */
const FANOUT_TIMEOUT_MS = 120_000;

const emptyResult = (ran: boolean, reason?: string): PollerResult => ({
  ran,
  ...(reason ? { reason } : {}),
  enrolled: 0,
  introsSent: 0,
  enrollmentHeld: 0,
  enrollmentDeferred: 0,
  phonesRefreshed: 0,
  phoneGoneUnsubscribed: 0,
  scheduledFired: 0,
  eventsProcessed: 0,
  wakesEnqueued: 0,
  staleConsumed: 0,
  lateAgendaConsumed: 0,
  futureSummaryHeld: 0,
  emptyBriefConsumed: 0,
  fanoutFailed: 0,
  editorialCostUsd: 0,
});

/**
 * A tick this old is taken for dead, and the next one runs in its place. A
 * tick awaits the network (the editorial pass, Bird, two databases), and one
 * await that never settles would otherwise hold the lock until the process
 * restarts: every later tick is skipped, nothing fails, and no reader hears
 * about any meeting. A normal tick ends in seconds, or in a few minutes when
 * it pays for editorial passes.
 *
 * A tick that is only slow can still be running when its replacement starts.
 * That is safe: enrollment is fenced on the unique userId, scheduled fires on
 * firedAt and the fan-out on the processed-event row, the same fences a
 * second instance relies on. The cost is a second editorial pass for an
 * event that both ticks reach.
 */
export const STUCK_TICK_MS = 30 * 60_000;

/** An event that could fan out and has not, for this long, is an alarm. Every
 *  cause the tick knows (a failed editorial pass, a failed fan-out) has its
 *  own alarm; this one is for the cause nobody wrote a branch for. */
export const WAITING_EVENT_ALARM_MS = 60 * 60_000;

/** How often one standing problem repeats its alarm. The tick runs every two
 *  minutes, and a failure that outlives one tick usually outlives thirty. */
export const ALARM_REPEAT_MS = 60 * 60_000;

/**
 * How long an event stays out of the tick's MAX_EVENTS_PER_TICK slots after
 * its second failure in a row (editorial pass or fan-out). Without it the
 * oldest events that keep failing take the same slots on every tick, and four
 * of them hold every later event of every city. It also stops a failing
 * fan-out from paying for a new editorial pass every two minutes. The first
 * failure is retried on the next tick: most failures are one bad response,
 * and an agenda that waits ten minutes can miss the start of its meeting.
 */
export const FAILED_EVENT_RETRY_MS = 10 * 60_000;

/** One poller run is in flight at a time per process; a tick that lands
 *  while another runs is skipped, not queued — until that other one is
 *  older than STUCK_TICK_MS. The object is the claim: a tick that was
 *  replaced must not release its successor's lock when it finally returns. */
let running: { since: Date } | null = null;

/** When each standing alarm last fired, by key. */
const alarmedAt = new Map<string, number>();

/** The events that are ready to fan out and have not, by identity: when the
 *  poller first saw each one ready, the earliest time of its next attempt, and
 *  how many attempts failed. In memory on purpose: a restart resets all three,
 *  and a restart is also what clears most of the reasons an event would wait. */
const waitingEvents = new Map<string, { since: number; retryAt: number; failures: number }>();

/** True when `key` has not alarmed inside ALARM_REPEAT_MS, and marks it. */
function alarmDue(key: string, at: Date): boolean {
  for (const [k, last] of alarmedAt) {
    if (at.getTime() - last >= ALARM_REPEAT_MS) alarmedAt.delete(k);
  }
  if (alarmedAt.has(key)) return false;
  alarmedAt.set(key, at.getTime());
  return true;
}

/** Forget the lock, the alarm clocks and the waiting events. For tests: the
 *  three live in module scope, and one test must not mute the next. */
export function resetPollerMemory(): void {
  running = null;
  alarmedAt.clear();
  waitingEvents.clear();
}

/** Short enough for one webhook post: Discord refuses content over 2000
 *  characters, and a Prisma error carries the whole failing call. */
const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

export async function runPollerTick(
  overrides: PollerDeps = {},
  opts: { seedOnly?: boolean } = {},
): Promise<PollerResult> {
  if (!overrides.db && !hasNotisDb()) return emptyResult(false, "no notis database");
  const alert = overrides.alert ?? defaultAlert;
  const at = (overrides.now ?? (() => new Date()))();
  const previous = running;
  const previousAgeMs = previous ? at.getTime() - previous.since.getTime() : 0;
  if (previous && previousAgeMs < STUCK_TICK_MS) {
    return emptyResult(false, "previous tick still running");
  }
  // Claimed before the first await, so two ticks cannot both pass the check.
  const claim = { since: at };
  running = claim;
  try {
    if (previous && alarmDue("stuck-tick", at)) {
      await alert(
        `a tick that started at ${previous.since.toISOString()} has not returned after ${Math.round(
          previousAgeMs / 60_000,
        )} minutes, and every tick since was skipped behind it: no enrollment, no scheduled wake and no meeting event in that time. A new tick runs in its place now. The usual cause is a network call that never returns; a tick that is only very slow looks the same.`,
      );
    }
    return await tick(overrides, opts);
  } catch (error) {
    // A tick that throws stops every phase after the one that threw, and the
    // next tick throws at the same place. The caller's console.error was the
    // only trace of that.
    const message = errorText(error);
    // Keyed on the kind of error, not on its text: a Prisma timeout quotes
    // the elapsed milliseconds, so its text is new on every tick.
    const kind =
      (error as { code?: string }).code ?? (error instanceof Error ? error.name : "unknown");
    if (alarmDue(`tick:${kind}`, at)) {
      await alert(
        `tick failed, and the phases after the failure did not run: ${message}. The next tick retries; this alarm repeats at most once every ${
          ALARM_REPEAT_MS / 60_000
        } minutes while it keeps failing.`,
      );
    }
    throw error;
  } finally {
    if (running === claim) running = null;
  }
}

async function tick(
  overrides: PollerDeps,
  opts: { seedOnly?: boolean },
): Promise<PollerResult> {
  const db = overrides.db ?? notisDb();
  const main = overrides.main ?? (hasMainDb() ? mainDb() : null);
  const bird = overrides.bird ?? realBird;
  const alert = overrides.alert ?? defaultAlert;
  const now = overrides.now ?? (() => new Date());
  const rng = overrides.rng ?? Math.random;
  const editorial =
    overrides.editorial ??
    (async (
      cityId: string,
      meetingId: string,
      phase: "agenda" | "summary",
      authorityType: AuthorityType,
    ) => {
      const { brief, costUsd } = await editorialPass(
        cityId,
        meetingId,
        buildDeps(),
        phase,
        authorityType,
      );
      return { brief, costUsd };
    });

  const result = emptyResult(true);

  if (main) {
    await enrollNewTargets(db, main, bird, alert, now, result);
    await reconcileSubscriptions(db, main, now, result);
  }
  await fireScheduledWakes(db, now, rng, result);
  if (main) {
    await processMeetingEvents(db, main, alert, now, rng, editorial, opts, result);
  }

  await putSetting(db, POLLER_STATUS_KEY, {
    at: now().toISOString(),
    ...(({ ran: _ran, reason: _reason, ...counts }) => counts)(result),
  });
  return result;
}

/**
 * Phase (a) — enrollment ceremony. A reader with phone delivery on and no
 * subscription (any status — never resurrect) gets one: profile seeded from
 * preferences, the `signup` origin, and its intro. Every reader arrives
 * here through the site's signup now: the readers of the old templates
 * moved over batch by batch from the release panel, before the signup
 * switched to Νότης and the panel went. MAX_ENROLLMENTS_PER_TICK still caps
 * the phase, because that move is a deploy step rather than an invariant.
 *
 * Three conditions gate a ceremony, and all three exist to keep enrollment
 * and its intro inseparable — a subscription is skipped forever once it
 * exists, so a ceremony that commits without delivering leaves that reader
 * permanently silent:
 * - paused: enrolling without the intro recreates the silent-cohort
 *   problem, so a paused deployment enrolls nobody;
 * - quiet hours: the intro is a cold proactive template like any other and
 *   is held to the 09:00 release rather than sent at 01:00;
 * - an unaddressable template: without its Bird project id every intro
 *   fails non-retryably, so the readers who need that shell wait and the
 *   operator hears about it once.
 */
async function enrollNewTargets(
  db: PrismaClient,
  main: MainViewsClient,
  bird: BirdLike,
  alert: (message: string) => Promise<void>,
  now: () => Date,
  result: PollerResult,
): Promise<void> {
  const settings = await getProactiveSettings(db);
  if (settings.paused) return;
  if (isQuietHour(now())) return;

  const targets = await main.fanoutTargetRow.findMany({
    where: { notifyByPhone: true, phone: { not: null } },
    orderBy: [{ userId: "asc" }, { cityId: "asc" }],
  });
  if (targets.length === 0) return;

  const byUser = new Map<string, FanoutTargetRow[]>();
  for (const row of targets) {
    const rows = byUser.get(row.userId) ?? [];
    rows.push(row);
    byUser.set(row.userId, rows);
  }

  const existing = await db.notisSubscription.findMany({
    where: { userId: { in: [...byUser.keys()] } },
    select: { userId: true },
  });
  for (const sub of existing) byUser.delete(sub.userId);
  if (byUser.size === 0) return;

  const origin: EnrollmentOrigin = "signup";
  const canSend = (name: TemplateName) => bird.canSendTemplate(name);
  const template = currentTemplate(introTemplateFor(origin), canSend);
  if (!canSend(template)) {
    result.enrollmentDeferred += byUser.size;
    // Checked with readers in hand, not every tick, and once per process:
    // alerting on an idle misconfiguration would page on every tick
    // forever.
    if (!unaddressableAlerted.has(template)) {
      unaddressableAlerted.add(template);
      await alert(
        `enrollment held: readers are ready but the ${template} template has no Bird project id — enrolling them now would leave them permanently without an intro. Set BIRD_WHATSAPP_TEMPLATE_${template.toUpperCase()} and the next tick enrolls them`,
      );
    }
    return;
  }

  const held: string[] = [];
  let enrolled = 0;
  for (const [userId, rows] of byUser) {
    if (enrolled >= MAX_ENROLLMENTS_PER_TICK) {
      result.enrollmentDeferred++;
      continue;
    }
    const raw = normalizePhone(rows[0].phone);
    if (!raw) continue;
    // The last gate before a number that reaches nobody becomes a
    // subscription that can never be re-enrolled. The main app applies the
    // same rule on every write; held users retry every tick, so a repair
    // there takes effect here on its own.
    const parsed = normalizeMobilePhone(raw);
    if (!parsed.ok) {
      held.push(`${userId} (${parsed.reason})`);
      continue;
    }
    const phone = parsed.e164;
    if (isHeldForMarketing(template, phone)) {
      held.push(`${userId} (+1 number while ${template} is a marketing shell)`);
      continue;
    }
    const holder = await db.notisSubscription.findFirst({
      where: { phone, status: "active", NOT: { userId } },
      select: { userId: true },
    });
    if (holder) {
      held.push(`${userId} (phone already on ${holder.userId})`);
      continue;
    }
    const cities = toCityPreferences(rows);
    const rendered = renderTemplate(template);

    // A plain create, not an upsert: the unique userId is what makes the
    // ceremony run exactly once. Two ticks (a second instance, or the CLI
    // beside the interval) can both pass the `existing` pre-read, and an
    // upsert would absorb the conflict and let the loser send a
    // SECOND intro. The loser's transaction now rolls back whole.
    let enrollment: { subId: string; introId: string };
    try {
      enrollment = await db.$transaction(async (tx) => {
        const sub = await tx.notisSubscription.create({
          data: {
            userId,
            phone,
            status: "active",
            origin,
            profileText: seedProfileFromPreferences(cities),
            userName: rows[0].userName,
          },
          select: { id: true },
        });
        // No decision row: the intro's text reaches the agent through the
        // conversation (its message row, once sent), and the panel's intro
        // bubble renders from the subscription's origin.
        const intro = await tx.notisMessage.create({
          data: {
            subscriptionId: sub.id,
            direction: "outbound",
            body: rendered.body,
            channel: "whatsapp",
            proactive: true,
            railed: true,
            deliveryMode: "template",
            template,
            status: "pending",
          },
          select: { id: true },
        });
        return { subId: sub.id, introId: intro.id };
      });
    } catch (error) {
      // Another tick enrolled this user first; it owns the intro.
      if (isUniqueViolation(error)) continue;
      throw error;
    }

    result.enrolled++;
    enrolled++;
    const sub = await db.notisSubscription.findUnique({ where: { id: enrollment.subId } });
    if (sub) {
      // What the send did, not that it was attempted. A rail can suppress the
      // intro between the gate above and the handset — the deployment pauses
      // in that second — and a counter that reads "sent" for a suppressed
      // message tells the operator this reader was greeted when they were not.
      const outcome = await deliverPendingMessage(db, bird, enrollment.introId, sub, alert);
      // The SMS leg counts: a WhatsApp template that fails terminally falls
      // through to SMS with the same body, and that reader was greeted. The
      // outcome keeps `status: "failed"` for the WhatsApp attempt, so reading
      // the status alone undercounts every reader without WhatsApp.
      if (outcome?.status === "sent" || outcome?.smsFallback === "sent") result.introsSent++;
    }
  }

  result.enrollmentHeld = held.length;
  // A held user stays held until someone fixes the number, and the poller
  // ticks every two minutes — so each one is reported once per process, not
  // every tick.
  const fresh = held.filter((entry) => !heldAlerted.has(entry));
  if (fresh.length > 0) {
    for (const entry of fresh) heldAlerted.add(entry);
    await alert(
      `enrollment held for ${fresh.length} reader(s) whose intro cannot reach them — fix the number in the main app (or wait for the shell's category) and the next tick enrolls them: ${fresh.join(", ")}`,
    );
  }
}

/** Held-enrollment entries already reported, for the life of the process. */
const heldAlerted = new Set<string>();
/** Shells already reported as unaddressable, for the life of the process. */
const unaddressableAlerted = new Set<TemplateName>();

/**
 * Phase (b) — reconciliation for existing subscriptions: refresh phone and
 * name (write only on change — updatedAt is the conversation list's sort
 * key), and unsubscribe when the phone is GONE,
 * with a model-less wake row naming the reason. Never re-activates.
 */
async function reconcileSubscriptions(
  db: PrismaClient,
  main: MainViewsClient,
  now: () => Date,
  result: PollerResult,
): Promise<void> {
  const subs = await db.notisSubscription.findMany({
    select: { id: true, userId: true, phone: true, status: true, userName: true },
  });
  if (subs.length === 0) return;
  const userIds = subs.map((s) => s.userId);

  const users = await main.notisUserRow.findMany({ where: { id: { in: userIds } } });
  const userById = new Map(users.map((u) => [u.id, u]));

  for (const sub of subs) {
    const user = userById.get(sub.userId);
    // A missing user row is account deletion — the janitor's domain, with
    // its blast-radius guard. Not ours.
    if (!user) continue;

    const newPhone = normalizePhone(user.phone);
    if (!newPhone) {
      if (sub.status === "active") {
        const at = now();
        await db.$transaction(async (tx) => {
          // The same cleanup as every other unsubscribe site: sendFreeform
          // needs only birdConversationId (which survives), so without the
          // suppression the sweeper would deliver a leftover pending row
          // after the phone was removed.
          await markUnsubscribed(tx, sub, { at, clearPhone: true });
          await recordSystemDecision(tx, sub.id, at, {
            rationale:
              "(σύστημα) Ο αριθμός τηλεφώνου αφαιρέθηκε από τον λογαριασμό — απεγγραφή. Επανεγγραφή μόνο με ρητή ενέργεια του χρήστη.",
            unsubscribe: { reason: "phone removed" },
          });
        });
        result.phoneGoneUnsubscribed++;
      }
      continue;
    }

    // The same repair enrollment applies: a number the main app stored
    // without its country code is refreshed in E.164, and a number that is
    // not a mobile at all leaves the last good one in place.
    const parsed = normalizeMobilePhone(newPhone);
    const data: Prisma.NotisSubscriptionUpdateInput = {};
    if (parsed.ok && parsed.e164 !== sub.phone) data.phone = parsed.e164;
    if (user.name && user.name !== sub.userName) data.userName = user.name;
    if (Object.keys(data).length === 0) continue;
    if (data.phone) result.phonesRefreshed++;
    await db.notisSubscription.update({ where: { id: sub.id }, data });
  }
}

/**
 * Phase (c) — fire due scheduled wakes: fenced on firedAt so overlapping
 * ticks fire each note once, quiet-clamped so a 02:00 note lands after
 * 09:00, and enqueued on the batch lane where it coalesces with any
 * meeting events of the same morning. Notes of unsubscribed readers are
 * consumed without a wake — ΣΤΟΠ said stop.
 */
async function fireScheduledWakes(
  db: PrismaClient,
  now: () => Date,
  rng: () => number,
  result: PollerResult,
): Promise<void> {
  const due = await db.notisScheduledWake.findMany({
    where: { firedAt: null, runAfter: { lte: now() } },
    take: 100,
  });
  if (due.length === 0) return;

  const subs = await db.notisSubscription.findMany({
    where: { id: { in: [...new Set(due.map((n) => n.subscriptionId))] } },
    select: { id: true, userId: true, status: true },
  });
  const subById = new Map(subs.map((s) => [s.id, s]));

  for (const note of due) {
    const sub = subById.get(note.subscriptionId);
    const clamped = clampToActiveHours(now(), rng);
    await db.$transaction(async (tx) => {
      const fenced = await tx.notisScheduledWake.updateMany({
        where: { id: note.id, firedAt: null },
        data: { firedAt: now() },
      });
      if (fenced.count !== 1) return;
      if (!sub || sub.status === "unsubscribed") return;
      const event: WakeEvent = {
        type: "scheduled",
        at: clamped.toISOString(),
        reason: note.reason,
        origin: note.origin,
      };
      await enqueueBatchWake(tx, {
        subscriptionId: note.subscriptionId,
        event,
        runAfter: clamped,
      });
      result.scheduledFired++;
    });
  }
}

/**
 * Record an event as consumed without a wake — the same row seedOnly writes,
 * with no brief and no fan-out. Returns false when a concurrent tick got
 * there first.
 */
async function consumeEvent(db: PrismaClient, row: MeetingEventRow): Promise<boolean> {
  try {
    await db.notisProcessedEvent.create({
      data: {
        taskId: row.taskId,
        type: row.type,
        cityId: row.cityId,
        meetingId: row.meetingId,
        meetingName: row.meetingName,
        meetingKind: row.meetingKind,
        urgent: row.urgent,
        sessionNumber: row.sessionNumber,
        meetingDate: row.meetingDate,
        adminBodyName: row.adminBodyName,
      },
    });
    return true;
  } catch {
    // Raced by a concurrent tick — already recorded.
    return false;
  }
}

/**
 * Phase (d) — meeting events: only released meetings (the public MCP gates
 * on released, so an early wake cannot ground; unreleased events are NOT
 * recorded, and a later release fires naturally). Dedup by (cityId,
 * meetingId, type), so a re-processed meeting is not fresh news — a failed
 * task recorded nothing, so its retry still fires.
 * One editorial pass per event, shared by every subscriber; the
 * processed row and all fan-out queue rows commit in one transaction, so
 * dedup-vs-fanout is crash-consistent.
 */
async function processMeetingEvents(
  db: PrismaClient,
  main: MainViewsClient,
  alert: (message: string) => Promise<void>,
  now: () => Date,
  rng: () => number,
  editorial: NonNullable<PollerDeps["editorial"]>,
  opts: { seedOnly?: boolean },
  result: PollerResult,
): Promise<void> {
  const candidates = await main.meetingEventRow.findMany({
    where: {
      released: true,
      completedAt: { gte: new Date(now().getTime() - EVENT_LOOKBACK_MS) },
    },
    orderBy: { completedAt: "asc" },
  });
  if (candidates.length === 0) {
    // Nothing is ready, so nothing waits. An entry left here would keep its
    // old clock if the same meeting came back into the feed.
    waitingEvents.clear();
    return;
  }

  // Dedup on the MEETING and its phase, never on the task. Re-processing a
  // meeting writes a new TaskStatus row, so a taskId key would read a re-run
  // as news and send the same agenda or the same summary twice — and the
  // tool that re-runs tasks works on lists of them.
  const identity = (row: { cityId: string; meetingId: string; type: string }) =>
    `${row.cityId}\u0000${row.meetingId}\u0000${row.type}`;
  const processed = await db.notisProcessedEvent.findMany({
    where: {
      OR: candidates.map((c) => ({
        cityId: c.cityId,
        meetingId: c.meetingId,
        type: c.type,
      })),
    },
    select: { cityId: true, meetingId: true, type: true },
  });
  const processedIds = new Set(processed.map(identity));
  // Collapse duplicates WITHIN the tick too. A re-run leaves two succeeded
  // task rows for the same meeting and phase, and both land in one lookback
  // window. The processed row only exists after the first one commits, so
  // without this the second pays a full editorial pass and then throws it
  // away on the unique violation — and burns a MAX_EVENTS_PER_TICK slot
  // doing it. Candidates arrive ordered completedAt asc, so the first wins.
  const byIdentity = new Map<string, MeetingEventRow>();
  for (const c of candidates) {
    const id = identity(c);
    if (!processedIds.has(id) && !byIdentity.has(id)) byIdentity.set(id, c);
  }
  const unprocessed = [...byIdentity.values()];

  if (opts.seedOnly) {
    // Quiet start: mark the whole backlog consumed, wake nobody, alarm about
    // nothing. Every disposition is the same here, data errors included — a
    // seeded deployment must not act on anything it finds, and a row left
    // unconsumed would fan out to the whole cohort on some later tick.
    for (const row of unprocessed) {
      if (await consumeEvent(db, row)) result.eventsProcessed++;
    }
    return;
  }

  // Sort every unprocessed event by classifyEvent's table, then act on each
  // bucket. Consuming records the row the same way seedOnly does, so it stops
  // re-surfacing every tick, with no editorial pass and nothing enqueued.
  const staleBefore = new Date(now().getTime() - STALE_MEETING_MS);
  const at = now();
  const byDisposition = new Map<EventDisposition, MeetingEventRow[]>();
  for (const row of unprocessed) {
    const disposition = classifyEvent(row, at, staleBefore);
    byDisposition.set(disposition, [...(byDisposition.get(disposition) ?? []), row]);
  }

  for (const row of byDisposition.get("stale") ?? []) {
    if (await consumeEvent(db, row)) result.staleConsumed++;
  }
  for (const row of byDisposition.get("late-agenda") ?? []) {
    if (await consumeEvent(db, row)) result.lateAgendaConsumed++;
  }
  // Deliberately NOT consumed — see classifyEvent. The settings key holds the
  // alarm to once per meeting instead of once per tick, so the
  // alarm has to carry the whole remedy: it is the only one ops gets.
  for (const row of byDisposition.get("future-summary") ?? []) {
    result.futureSummaryHeld++;
    const key = futureSummaryAlertKey(row.cityId, row.meetingId);
    if (await hasSetting(db, key)) continue;
    await alert(
      `summarize completed for ${row.cityId}/${row.meetingId} (${row.taskId}) but the meeting is dated ${row.meetingDate.toISOString()}, in the future — nobody was woken. ` +
        `Fix CouncilMeeting.dateTime. Do it within ${EVENT_LOOKBACK_MS / 86_400_000} days of the task completing and the next tick fans the event out by itself; after that the row leaves the event feed, so re-run the summarize task to bring it back.`,
    );
    await putSetting(db, key, { at: at.toISOString(), taskId: row.taskId });
  }

  const fresh = byDisposition.get("fanout") ?? [];
  // The clock of an event starts when the poller first sees it ready, not at
  // completedAt: a meeting is often released days after its task completed.
  const freshIds = new Set(fresh.map(identity));
  for (const id of waitingEvents.keys()) {
    if (!freshIds.has(id)) waitingEvents.delete(id);
  }
  for (const id of freshIds) {
    if (!waitingEvents.has(id)) {
      waitingEvents.set(id, { since: at.getTime(), retryAt: 0, failures: 0 });
    }
  }
  if (fresh.length === 0) return;
  /** The event has its processed row: it waits for nothing any more. */
  const settle = (row: MeetingEventRow) => waitingEvents.delete(identity(row));
  /** The attempt failed. The first failure is retried on the next tick; from
   *  the second, the event stays out of the slots for FAILED_EVENT_RETRY_MS. */
  const failed = (row: MeetingEventRow) => {
    const entry = waitingEvents.get(identity(row));
    if (!entry) return;
    entry.failures++;
    if (entry.failures > 1) entry.retryAt = at.getTime() + FAILED_EVENT_RETRY_MS;
  };

  const subs = await db.notisSubscription.findMany({
    where: { status: "active" },
    select: { id: true, userId: true },
  });

  const upcoming = fresh
    .filter((row) => (waitingEvents.get(identity(row))?.retryAt ?? 0) <= at.getTime())
    .slice(0, MAX_EVENTS_PER_TICK);
  // The audience comes straight from the live view: dropping a city from
  // your preferences, or switching the WhatsApp channel off (one consent
  // per reader, on every row of theirs), takes effect this tick. A reader
  // who said ΣΤΟΠ to the old templates carries notifyByPhone=false and must
  // never be woken.
  const cityTargets = await main.fanoutTargetRow.findMany({
    where: {
      cityId: { in: [...new Set(upcoming.map((r) => r.cityId))] },
      notifyByPhone: true,
    },
  });
  // The audience rule of a meeting (#829), the poller's step of it. An event
  // with followersOnly (a secondary body) wakes the readers who follow that
  // body. Every other event wakes every reader of the city: the
  // notis_meeting_events view already left out such an event in a city
  // without notifications. preferenceCoversBody and meetingAudienceWhere
  // (src/lib/utils/bodyTier.ts in the main app) are the same rule.
  const usersByCity = new Map<string, Set<string>>();
  const usersByBody = new Map<string, Set<string>>();
  for (const t of cityTargets) {
    const set = usersByCity.get(t.cityId) ?? new Set<string>();
    set.add(t.userId);
    usersByCity.set(t.cityId, set);
    for (const bodyId of followedBodyIds(t.bodies)) {
      const followers = usersByBody.get(bodyId) ?? new Set<string>();
      followers.add(t.userId);
      usersByBody.set(bodyId, followers);
    }
  }

  for (const row of upcoming) {
    const wanted = row.followersOnly
      ? (row.adminBodyId ? usersByBody.get(row.adminBodyId) : undefined)
      : usersByCity.get(row.cityId);
    const audience = subs.filter((sub) => wanted?.has(sub.userId));
    const phase = row.type === "processAgenda" ? "agenda" : "summary";

    // Nobody to wake: record the event as consumed without paying for an
    // editorial pass. A subscriber arriving later gets the NEXT event.
    if (audience.length === 0) {
      if (await consumeEvent(db, row)) result.eventsProcessed++;
      settle(row);
      continue;
    }

    let brief: EditorialBrief;
    let costUsd: number;
    try {
      ({ brief, costUsd } = await editorial(
        row.cityId,
        row.meetingId,
        phase,
        authorityTypeOf(row.authorityType),
      ));
    } catch (error) {
      // No processed row: a later tick retries. The loop continues, and an
      // event that keeps failing backs off, so poison meetings cannot starve
      // the feed.
      failed(row);
      if (alarmDue(`editorial:${identity(row)}`, at)) {
        await alert(
          `editorial pass failed for ${row.cityId}/${row.meetingId} (${row.taskId}): ${errorText(
            error,
          )}. This alarm repeats at most once every ${
            ALARM_REPEAT_MS / 60_000
          } minutes while it keeps failing.`,
        );
      }
      continue;
    }

    // The meeting holds nothing to rank. Two very different things look like
    // this, and the difference is time.
    //
    // The main app now sets a task to succeeded only after its handler has
    // written the subjects. Before that change the status flipped first, and
    // a real meeting looked empty for a few seconds after its event appeared;
    // a deployment that still runs the old order, or any other reason the
    // rows lag the status, gets the same grace. Leave those alone. The next
    // tick sees the subjects and fans out as normal — which is what the old
    // 400 did by accident, and what consuming here would have destroyed.
    //
    // Past the settle window the emptiness is the meeting's own: a λογοδοσία
    // session whose agenda has no numbered items, or an extraction that found
    // none. Consume it, because an event left unconsumed holds one of
    // MAX_EVENTS_PER_TICK for the whole lookback window and starves the feed.
    // Alert first, because consuming cannot be undone: the dedup identity is
    // (city, meeting, type), so a corrected re-run of the same task never
    // reaches the fan-out again.
    if (brief.subjects.length === 0) {
      if (now().getTime() - row.completedAt.getTime() < EMPTY_BRIEF_SETTLE_MS) continue;
      await alert(
        `${row.cityId}/${row.meetingId} (${row.taskId}, ${row.type}) has no subjects ${
          EMPTY_BRIEF_SETTLE_MS / 60_000
        } minutes after its task completed, so nobody was woken for it. ` +
          `That is normal for a session with no numbered agenda. If this meeting SHOULD have subjects, re-run the task — and delete its NotisProcessedEvent row for (${row.cityId}, ${row.meetingId}, ${row.type}) first, or the re-run is deduped away.`,
      );
      if (await consumeEvent(db, row)) result.emptyBriefConsumed++;
      settle(row);
      continue;
    }

    const event: WakeEvent = {
      type: phase === "agenda" ? "agenda_processed" : "meeting_summarized",
      at: row.completedAt.toISOString(),
      cityId: row.cityId,
      meetingId: row.meetingId,
      meetingName: row.meetingName,
      meetingKind: row.meetingKind,
      urgent: row.urgent,
      sessionNumber: row.sessionNumber,
      meetingDate: row.meetingDate.toISOString(),
      adminBody: row.adminBodyName,
      authorityType: authorityTypeOf(row.authorityType),
      brief,
    };
    // Let sibling events settle before the wake runs: two sessions of one
    // council day are summarized minutes apart, and each woke the reader on
    // its own — 215 second pushes within an hour in six weeks, 142 of them
    // on one Athens evening. Delayed, the second event merges into the
    // first event's pending batch row and the reader gets one wake. Not
    // across 23:00, though: a settle that lands in quiet hours would become
    // an eleven-hour hold. And an agenda whose meeting starts inside the
    // settle window goes out now, or it previews a session already running.
    const tick = now();
    const settled = new Date(tick.getTime() + MEETING_SETTLE_MS);
    const startsSoon =
      phase === "agenda" && row.meetingDate.getTime() - tick.getTime() < MEETING_SETTLE_MS;
    const runAfter = clampToActiveHours(isQuietHour(settled) || startsSoon ? tick : settled, rng);

    try {
      // This transaction scales with the audience: one processed-event row plus
      // one enqueueBatchWake per subscriber, each a few round trips. Prisma's
      // default 5s budget rolls back at a few hundred subscribers, and because
      // the paid editorial pass ran above (before the transaction), a rollback
      // makes the next tick re-run it and time out again — a permanent loop. A
      // generous budget holds it for a large audience; a set-based enqueue for
      // the whole audience is the real fix when a single city grows past that.
      await db.$transaction(
        async (tx) => {
          await tx.notisProcessedEvent.create({
            data: {
              taskId: row.taskId,
              type: row.type,
              cityId: row.cityId,
              meetingId: row.meetingId,
              meetingName: row.meetingName,
              meetingKind: row.meetingKind,
              urgent: row.urgent,
              sessionNumber: row.sessionNumber,
              meetingDate: row.meetingDate,
              adminBodyName: row.adminBodyName,
              brief: brief as unknown as Prisma.InputJsonValue,
              briefCostUsd: costUsd,
            },
          });
          for (const sub of audience) {
            await enqueueBatchWake(tx, { subscriptionId: sub.id, event, runAfter });
          }
        },
        { timeout: FANOUT_TIMEOUT_MS },
      );
      // Counted after the commit: a rolled-back transaction enqueued nothing.
      result.wakesEnqueued += audience.length;
      result.eventsProcessed++;
      result.editorialCostUsd += costUsd;
      settle(row);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "P2002") {
        settle(row); // raced by a concurrent tick, which recorded it
        continue;
      }
      // No processed row: a later tick retries. A rethrow here ended the
      // tick, and candidates arrive oldest first, so one event whose fan-out
      // kept failing held every later event of every city behind it.
      // The pass was paid although nothing was recorded.
      result.fanoutFailed++;
      result.editorialCostUsd += costUsd;
      failed(row);
      if (alarmDue(`fanout:${identity(row)}`, at)) {
        await alert(
          `fan-out failed for ${row.cityId}/${row.meetingId} (${row.taskId}, ${row.type}), audience ${
            audience.length
          }: ${errorText(error)}. Nothing was recorded and nobody was woken for it. The next tick retries one time; after a second failure the retries are ${
            FAILED_EVENT_RETRY_MS / 60_000
          } minutes apart. Each retry pays for the editorial pass again. This alarm repeats at most once every ${
            ALARM_REPEAT_MS / 60_000
          } minutes while it keeps failing.`,
        );
      }
    }
  }

  // Whatever the cause, and above all a cause with no alarm of its own. An
  // event that this tick consumed or fanned out is settled, so it is not here.
  const waiting = fresh.filter((row) => {
    const entry = waitingEvents.get(identity(row));
    return entry !== undefined && at.getTime() - entry.since >= WAITING_EVENT_ALARM_MS;
  });
  if (waiting.length > 0 && alarmDue("waiting-events", at)) {
    const listed = waiting
      .slice(0, 10)
      .map((row) => `${row.cityId}/${row.meetingId} (${row.type})`)
      .join(", ");
    await alert(
      `${waiting.length} meeting event(s) have been ready to fan out for over ${
        WAITING_EVENT_ALARM_MS / 60_000
      } minutes and are still not processed: ${listed}${
        waiting.length > 10 ? ", …" : ""
      }. Readers have not heard about these meetings. Check the alarms above this one for a failing editorial pass or fan-out; with none, the feed is slower than ${MAX_EVENTS_PER_TICK} events per tick can drain.`,
    );
  }
}
