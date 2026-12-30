import { seedProfileFromPreferences } from "@/agent/profileSeed";
import type { WakeEvent } from "@/agent/types";
import { alert as sendAlert } from "@/lib/alert";
import { BirdLike } from "@/lib/bird";
import { ExtractedMessageFields, failureReasonOf } from "@/lib/bird-extract";
import { citiesForUser, findUserByPhone } from "@/lib/fanout";
import { hasMainDb, mainDb } from "@/lib/main-db";
import { normalizePhone } from "@/lib/phone";
import { maybeSendSmsFallback, sendPendingMessages, sendSmsAndRecord } from "@/lib/queue";
import { enqueueLiveWake } from "@/lib/queue-core";
import { STOP_ALREADY_TEXT, STOP_CONFIRMATION_TEXT, isBareStop } from "@/lib/stop";
import { markUnsubscribed } from "@/lib/subscription";
import type {
  MessageStatus,
  NotisMessage,
  NotisSubscription,
  Prisma,
  PrismaClient,
} from "../../../../../generated/client";

/**
 * The webhook's routing decisions, separated from the HTTP shell so tests
 * drive them with fakes. Two subscriptions (main app + notis) receive every
 * Bird conversation event; this side answers every reader, and the main
 * app's webhook only reconciles the status of its own sends (the admin
 * test-send tool). A stranger's message — a phone no reader has — draws
 * silence from both, by design.
 */

export interface HandlerDeps {
  db: PrismaClient;
  bird: BirdLike;
  alert?: (message: string) => Promise<void>;
}

const webhookAlert = (alert?: (message: string) => Promise<void>) =>
  alert ?? ((message: string) => sendAlert("infra", "webhook", message));

export type InboundResult =
  | { action: "ignored"; reason: string }
  | { action: "status-updated" }
  | { action: "stopped" }
  | { action: "enqueued"; queueItemId: string };

// Delivery lifecycle rank: pending → sent → delivered → read; failed and
// read absorb. Rejects replayed/out-of-order webhooks that would regress a
// status (same defense as the main app, plus the real `read` state).
/**
 * Delivery is monotonic, and `failed` ranks with `sent`, not above
 * `delivered`: once Bird has told us the handset received a message, a later
 * failure event (a duplicate, or a retry of an earlier attempt) must not
 * rewrite that into a failure. Only a still-`sent` row can turn out to have
 * failed.
 */
const STATUS_RANK: Record<MessageStatus, number> = {
  pending: 0,
  sent: 1,
  failed: 2,
  delivered: 2,
  read: 3,
  // Suppressed rows never reached Bird, so no webhook can reference them;
  // ranked terminal for type completeness.
  suppressed: 3,
};

export function isForwardProgression(current: MessageStatus, next: MessageStatus): boolean {
  if (current === "read" || current === "failed" || current === "suppressed") return false;
  // A failure report AFTER the handset confirmed delivery is a stale or
  // out-of-order replay (Bird redelivers hours-old events) — delivered can
  // only advance to read, same terminal-delivered defense as the main app.
  if (next === "failed" && current === "delivered") return false;
  return STATUS_RANK[next] > STATUS_RANK[current];
}

/**
 * Repair a body that arrived as Bird's conversation-list snippet.
 *
 * A `conversation.updated` event carries `lastMessage.preview.text` and no
 * body of its own. The snippet stops at about 140 characters, so storing it
 * loses the end of what the reader wrote — and the wake then answers half a
 * sentence. The message itself is read back before anything touches the
 * text.
 *
 * A read that fails keeps the snippet: a cut message still beats no message,
 * and the alert tells the operator which conversation to look at.
 */
export async function resolveInboundBody(
  fields: ExtractedMessageFields,
  deps: HandlerDeps,
  subscriptionId: string,
): Promise<ExtractedMessageFields> {
  if (!fields.bodyFromPreview) return fields;
  const alert = webhookAlert(deps.alert);
  if (!fields.conversationId || !fields.birdMessageId) {
    await alert(
      `Inbound event carried only Bird's truncated preview and no ids to read the message back — storing the snippet (subscription ${subscriptionId})`,
    );
    return fields;
  }
  const body = await deps.bird.fetchMessageBody({
    conversationId: fields.conversationId,
    messageId: fields.birdMessageId,
  });
  if (!body) {
    await alert(
      `Could not read message ${fields.birdMessageId} back from Bird — storing its truncated preview (conversation ${fields.conversationId})`,
    );
    return fields;
  }
  return { ...fields, body, bodyFromPreview: false };
}

/** Outbound events: reconcile delivery status for a message notis sent.
 *  Unknown ids are the main app's messages — not ours to track. */
export async function handleOutboundStatus(
  fields: ExtractedMessageFields,
  deps: HandlerDeps,
): Promise<InboundResult> {
  const { db } = deps;
  if (!fields.birdMessageId) return { action: "ignored", reason: "no birdMessageId" };
  const existing = await db.notisMessage.findUnique({
    where: { birdMessageId: fields.birdMessageId },
  });
  if (!existing || existing.direction !== "outbound") {
    return { action: "ignored", reason: "not a notis outbound message" };
  }
  if (existing.status && isForwardProgression(existing.status, fields.status)) {
    // The status the progression check saw, kept apart from `existing`:
    // the write below is fenced on it.
    const observedStatus = existing.status;
    let failureReason = fields.status === "failed" ? fields.failureReason : undefined;
    if (fields.status === "failed" && !failureReason && fields.conversationId) {
      // The status event has not carried the detail so far — every failed
      // row read «άγνωστος λόγος» in the panel — but the record's terminal
      // state does. One read, and the row says why.
      const record = await deps.bird.fetchMessage({
        conversationId: fields.conversationId,
        messageId: fields.birdMessageId,
      });
      failureReason = failureReasonOf(record ?? undefined);
      if (!failureReason) {
        console.warn(
          `[notis:webhook] message ${fields.birdMessageId} failed with no reason on the event or the record (record keys: ${record ? Object.keys(record).join(",") : "none"})`,
        );
      }
    }
    // Fenced on the status the progression check saw: the read-back above
    // is a network round trip, and a `delivered` event that lands during it
    // must not be overwritten by this `failed` — nor answered with an SMS.
    const { count } = await db.notisMessage.updateMany({
      where: { id: existing.id, status: observedStatus },
      data: {
        status: fields.status,
        // Only keep a reason on failure; clear it otherwise (same rule as
        // the main app's webhook).
        // `?? null` must come LAST: a `(x ?? null)?.slice()` on a missing
        // reason yields undefined, which Prisma reads as "leave unchanged" —
        // keeping a stale reason from an earlier failure.
        failureReason: failureReason?.slice(0, 300) ?? null,
      },
    });
    if (count === 0) return { action: "ignored", reason: "status moved during read-back" };
    if (fields.status === "failed") {
      if (existing.channel === "sms") {
        // The SMS WAS the fallback — there is no next channel. The reader
        // missed a notification; the operator hears about it.
        await webhookAlert(deps.alert)(
          `SMS delivery failed for message ${existing.id}: ${failureReason ?? "unknown error"}`,
        );
      } else if (isMetaThrottleFailure(failureReason)) {
        // Meta throttled the NUMBER, not this reader: the message was never
        // refused for them, and a rate limit answered with a seven-segment
        // SMS per reader is the wrong lever. The operator hears about it;
        // the reader gets the next message.
        await webhookAlert(deps.alert)(
          `WhatsApp throttled message ${existing.id} (${failureReason}) — no SMS fallback; slow the sends down`,
        );
      } else {
        // Any terminal WhatsApp failure — template news OR a freeform reply
        // — continues over SMS: the conversation's second leg.
        await maybeSendSmsFallback(
          deps.db,
          deps.bird,
          { ...existing, failureReason: failureReason ?? existing.failureReason },
          webhookAlert(deps.alert),
        );
      }
    }
    return { action: "status-updated" };
  }
  return { action: "ignored", reason: "no forward progression" };
}


/**
 * Meta's rate-limit outcomes, by the codes Bird relays in the failure text:
 * 130429 (throughput), 131048 (spam rate limit), 131056 (pair rate limit).
 */
const META_THROTTLE_CODES = ["130429", "131048", "131056"];

export function isMetaThrottleFailure(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return META_THROTTLE_CODES.some((code) => reason.includes(code)) || /rate limit/i.test(reason);
}

/**
 * Inbound SMS for a phone notis serves. SMS exists here because our own
 * fallback footer says «ΣΤΟΠ για διακοπή» — so ΣΤΟΠ must work over SMS,
 * and any other reply deserves the agent, not a void. No enrollment on SMS
 * contact: an eligible first message enrolls via WhatsApp, never here.
 * Unknown phones stay ignored.
 */
export async function handleSmsInbound(
  fields: ExtractedMessageFields,
  deps: HandlerDeps,
): Promise<InboundResult> {
  const { db } = deps;
  if (!fields.birdMessageId || !fields.phone) {
    return { action: "ignored", reason: "missing message id or phone" };
  }
  const duplicate = await db.notisMessage.findUnique({
    where: { birdMessageId: fields.birdMessageId },
    select: { id: true },
  });
  if (duplicate) return { action: "ignored", reason: "duplicate birdMessageId" };

  const found = await findSubscriptionByPhone(db, fields.phone);
  if (!found) return { action: "ignored", reason: "sms from an unknown phone" };
  // The same gate as WhatsApp: a reassigned number must not be agent-served
  // — or unsubscribed by a stranger — over SMS.
  const gated = await gateExistingSubscription(db, found, fields.phone);
  if ("ignored" in gated) {
    return { action: "ignored", reason: gated.ignored };
  }
  const sub = gated.sub;

  // Only now, with the reader identified: an event that carried only Bird's
  // preview holds a message cut at ~140 characters, and every read below
  // needs the whole thing. After the gate, so an event for a phone notis
  // does not serve never spends a Bird round trip inside the webhook.
  const message = await resolveInboundBody(fields, deps, sub.id);

  if (isBareStop(message.body)) {
    return handleBareStop(sub, message, deps);
  }

  const event: WakeEvent = {
    type: "user_message",
    at: new Date().toISOString(),
    text: message.body,
  };
  const queueItemId = await db.$transaction(async (tx) => {
    await tx.notisMessage.create({
      data: {
        subscriptionId: sub.id,
        direction: "inbound",
        channel: "sms",
        body: message.body,
        birdMessageId: fields.birdMessageId,
      },
    });
    // Always touched: updatedAt is the conversation list's activity sort key.
    await tx.notisSubscription.update({
      where: { id: sub.id },
      data: { updatedAt: new Date() },
    });
    return enqueueLiveWake(tx, { subscriptionId: sub.id, event });
  });
  return { action: "enqueued", queueItemId };
}

/**
 * The main-DB gate for an EXISTING subscription, channel-agnostic: a number
 * the user no longer owns is not the user — on WhatsApp or SMS. Returns the
 * (possibly phone-canonicalized) subscription or the ignore reason. Fails
 * open when the main DB is unreachable: dropping a served reader's message
 * is worse than a rare wrong answer during an outage.
 */
async function gateExistingSubscription(
  db: PrismaClient,
  sub: NotisSubscription,
  phone: string,
): Promise<{ sub: NotisSubscription } | { ignored: string }> {
  if (!hasMainDb()) return { sub };
  const user = await mainDb().notisUserRow.findUnique({
    where: { id: sub.userId },
    select: { phone: true },
  });
  // A deleted account: the janitor purges the subscription; until then its
  // old number is nobody's.
  if (!user) return { ignored: "user no longer exists" };
  // A number this reader no longer owns is not this reader. After a phone
  // change, the OLD number still matches the stored subscription here —
  // stay silent; the new number self-heals through the enrollment upsert.
  const current = normalizePhone(user.phone);
  if (current && current !== normalizePhone(phone)) {
    return { ignored: "message from a number the user no longer has" };
  }
  // Canonicalize a stored form that differs only by the leading "+": the
  // lookup accepts both, and later sends address whatever is stored.
  if (current && current !== sub.phone) {
    const updated = await db.notisSubscription.update({
      where: { id: sub.id },
      data: { phone: current },
    });
    return { sub: updated };
  }
  return { sub };
}

async function findSubscriptionByPhone(
  db: PrismaClient,
  phone: string,
): Promise<NotisSubscription | null> {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  return db.notisSubscription.findFirst({
    where: { phone: { in: [normalized, normalized.slice(1)] } },
  });
}

/** Enroll a reader on their first inbound message: subscription with origin
 *  `inbound`, profile seeded exactly as the poller would seed it. No intro
 *  template — they opened the conversation themselves.
 *
 *  Upsert on userId, not create: the serve-or-enroll decision is phone-keyed,
 *  so a user whose main-app phone changed after enrollment lands here with a
 *  subscription that exists under the old phone — the upsert refreshes the
 *  phone (and absorbs the first-contact double-text race) instead of dying
 *  on the unique constraint and dropping the message. */
async function enrollFromInbound(
  db: PrismaClient,
  fields: ExtractedMessageFields,
): Promise<NotisSubscription | null> {
  if (!hasMainDb()) return null;
  const user = await findUserByPhone(fields.phone!);
  if (!user) return null;

  const cities = await citiesForUser(user.id);
  return db.notisSubscription.upsert({
    where: { userId: user.id },
    create: {
      userId: user.id,
      phone: normalizePhone(fields.phone),
      status: "active",
      origin: "inbound",
      profileText: seedProfileFromPreferences(cities),
      userName: user.name,
      birdConversationId: fields.conversationId,
    },
    update: {
      phone: normalizePhone(fields.phone),
      ...(fields.conversationId ? { birdConversationId: fields.conversationId } : {}),
      ...(user.name ? { userName: user.name } : {}),
    },
  });
}

/**
 * The deterministic ΣΤΟΠ pre-step: a bare stop keyword flips the
 * subscription without waking the agent. The inbound row, the state flip,
 * the decision row and the pending reply commit together; the reply itself
 * goes out after commit with the message row id as idempotency key.
 */
async function handleBareStop(
  sub: NotisSubscription,
  fields: ExtractedMessageFields,
  { db, bird, alert }: HandlerDeps,
): Promise<InboundResult> {
  const alreadyUnsubscribed = sub.status === "unsubscribed";
  const replyText = alreadyUnsubscribed ? STOP_ALREADY_TEXT : STOP_CONFIRMATION_TEXT;
  const at = new Date();

  const replyId = await db.$transaction(async (tx) => {
    await tx.notisMessage.create({
      data: {
        subscriptionId: sub.id,
        direction: "inbound",
        channel: fields.channel,
        body: fields.body,
        birdMessageId: fields.birdMessageId,
      },
    });
    // The state flip and its cleanup. The confirmation reply is created
    // below, after this statement, so it is the one outbound row that
    // survives the suppression.
    await markUnsubscribed(tx, sub, { at });
    // A model-less wake row records the decision (the reader's text lives on
    // the inbound message row, the reply on its own row below — this is only
    // the "what happened and why"). model/trace stay null: no model ran.
    const rationale = alreadyUnsubscribed
      ? "(σύστημα) Επανέλαβε ΣΤΟΠ ενώ ήταν ήδη απεγγεγραμμένος — υπενθύμιση."
      : "(σύστημα) Έστειλε ΣΤΟΠ — άμεση απεγγραφή χωρίς αφύπνιση.";
    const event = { type: "user_message", at: at.toISOString(), text: fields.body };
    const wake = await tx.notisWake.create({
      data: {
        subscriptionId: sub.id,
        eventType: "user_message",
        eventAt: at,
        event: event as unknown as Prisma.InputJsonValue,
        decision: "send",
        rationale,
        outcome: {
          decision: "send",
          rationale,
          messages: [replyText],
          scheduledWakes: [],
          ...(alreadyUnsubscribed ? {} : { unsubscribe: { reason: "ΣΤΟΠ" } }),
        } as unknown as Prisma.InputJsonValue,
        deliveryMode: "freeform",
        costUsd: 0,
        durationMs: 0,
      },
      select: { id: true },
    });
    const reply = await tx.notisMessage.create({
      data: {
        subscriptionId: sub.id,
        wakeId: wake.id,
        direction: "outbound",
        channel: fields.channel,
        body: replyText,
        deliveryMode: "freeform",
        status: "pending",
      },
      select: { id: true },
    });
    return reply.id;
  });

  if (fields.channel === "sms") {
    // The reader is talking to us over SMS — confirm there. Single attempt,
    // no idempotency key (the channels API has none); a lost confirmation
    // does not undo the unsubscribe, which committed above.
    if (!sub.phone) {
      await db.notisMessage.update({
        where: { id: replyId },
        data: { status: "failed", failureReason: "no phone on subscription" },
      });
      return { action: "stopped" };
    }
    await sendSmsAndRecord(
      db,
      bird,
      replyId,
      sub.phone,
      replyText,
      webhookAlert(alert),
      `ΣΤΟΠ confirmation SMS failed for ${sub.id}`,
    );
    return { action: "stopped" };
  }

  await sendPendingMessages(
    db,
    bird,
    [replyId],
    { id: sub.id, birdConversationId: fields.conversationId ?? sub.birdConversationId },
    webhookAlert(alert),
  );
  return { action: "stopped" };
}

/** Inbound WhatsApp message → dedupe → gate → ΣΤΟΠ pre-step → enqueue. */
export async function handleInbound(
  fields: ExtractedMessageFields,
  deps: HandlerDeps,
): Promise<InboundResult> {
  const { db } = deps;
  if (!fields.birdMessageId || !fields.phone) {
    return { action: "ignored", reason: "missing message id or phone" };
  }

  // Bird retries webhooks with the original ids — the unique index on
  // birdMessageId backstops races between concurrent deliveries.
  const duplicate = await db.notisMessage.findUnique({
    where: { birdMessageId: fields.birdMessageId },
    select: { id: true },
  });
  if (duplicate) return { action: "ignored", reason: "duplicate birdMessageId" };

  let sub = await findSubscriptionByPhone(db, fields.phone);
  if (!sub) {
    sub = await enrollFromInbound(db, fields);
    if (!sub) {
      // A phone no reader has. Silence, on purpose: there is nobody to
      // serve and nothing to promise.
      return { action: "ignored", reason: "unknown phone" };
    }
  } else {
    // The gate holds for EXISTING subscriptions too: a number the reader no
    // longer owns must not be answered as the reader.
    const gated = await gateExistingSubscription(db, sub, fields.phone);
    if ("ignored" in gated) {
      return { action: "ignored", reason: gated.ignored };
    }
    sub = gated.sub;
    if (fields.conversationId && sub.birdConversationId !== fields.conversationId) {
      sub = await db.notisSubscription.update({
        where: { id: sub.id },
        data: { birdConversationId: fields.conversationId },
      });
    }
  }

  // Only now, with the reader identified: an event that carried only Bird's
  // preview holds a message cut at ~140 characters, and every read below
  // needs the whole thing. After the gate, so an event for a phone notis
  // does not serve never spends a Bird round trip inside the webhook.
  const message = await resolveInboundBody(fields, deps, sub.id);

  if (isBareStop(message.body)) {
    return handleBareStop(sub, message, deps);
  }

  const event: WakeEvent = {
    type: "user_message",
    at: new Date().toISOString(),
    text: message.body,
  };
  const queueItemId = await db.$transaction(async (tx) => {
    await tx.notisMessage.create({
      data: {
        subscriptionId: sub.id,
        direction: "inbound",
        body: message.body,
        birdMessageId: fields.birdMessageId,
      },
    });
    // Always touched: updatedAt is the conversation list's activity sort key.
    await tx.notisSubscription.update({
      where: { id: sub.id },
      data: { updatedAt: new Date() },
    });
    return enqueueLiveWake(tx, { subscriptionId: sub.id, event });
  });

  return { action: "enqueued", queueItemId };
}
