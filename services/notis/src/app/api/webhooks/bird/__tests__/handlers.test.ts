import type { ExtractedMessageFields } from "@/lib/bird-extract";
import { STOP_ALREADY_TEXT, STOP_CONFIRMATION_TEXT } from "@/lib/stop";
import { type Row, makeFakeDb } from "../../../../../lib/__tests__/fake-db";
import { FakeBird } from "../../../../../lib/__tests__/fake-bird";
import {
  handleInbound,
  handleOutboundStatus,
  isForwardProgression,
  handleSmsInbound,
  resolveInboundBody,
} from "../handlers";
import { SMS_HELD_FOR_QUIET_HOURS } from "../../../../../lib/queue";

// Enrollment reads the main-DB views through these two modules; the fakes
// are swapped per test via the mocked module.
jest.mock("@/lib/main-db", () => ({
  hasMainDb: jest.fn(() => false),
  mainDb: jest.fn(),
}));
jest.mock("@/lib/fanout", () => ({
  findUserByPhone: jest.fn(async () => null),
  citiesForUser: jest.fn(async () => []),
}));

import { hasMainDb, mainDb } from "@/lib/main-db";
import { citiesForUser, findUserByPhone } from "@/lib/fanout";


const SUB: Row = {
  id: "sub1",
  userId: "user1",
  phone: "+306900000001",
  status: "active",
  origin: "inbound",
  unsubscribedAt: null,
  birdConversationId: "conv-1",
  profileText: "x",
  userName: "Μαρία",
};

function inbound(overrides: Partial<ExtractedMessageFields> = {}): ExtractedMessageFields {
  return {
    birdMessageId: "bm-1",
    conversationId: "conv-1",
    direction: "inbound",
    phone: "+306900000001",
    body: "Τι ψηφίστηκε χθες;",
    bodyFromPreview: false,
    channel: "whatsapp",
    status: "sent",
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (hasMainDb as jest.Mock).mockReturnValue(false);
  (findUserByPhone as jest.Mock).mockResolvedValue(null);
  (citiesForUser as jest.Mock).mockResolvedValue([]);
  // When a test flips hasMainDb on, the gate sees a user whose phone it
  // cannot compare by default.
  (mainDb as jest.Mock).mockReturnValue({
    notisUserRow: { findUnique: jest.fn(async () => ({ phone: null })) },
  });
});

describe("handleInbound", () => {
  it("persists the message and enqueues a live wake for a subscribed phone", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();

    const result = await handleInbound(inbound(), { db, bird, alert: async () => {} });

    expect(result.action).toBe("enqueued");
    expect(db.store.messages).toHaveLength(1);
    expect(db.store.messages[0]).toMatchObject({
      direction: "inbound",
      body: "Τι ψηφίστηκε χθες;",
      birdMessageId: "bm-1",
    });
    const items = [...db.store.queue.values()];
    expect(items).toHaveLength(1);
    expect(items[0].lane).toBe("live");
    expect(items[0].events).toEqual([
      expect.objectContaining({ type: "user_message", text: "Τι ψηφίστηκε χθες;" }),
    ]);
    expect(bird.sends).toHaveLength(0);
  });

  it("stays silent for a phone no reader has", async () => {
    const db = makeFakeDb();
    const bird = new FakeBird();

    const result = await handleInbound(inbound({ phone: "+306999999999" }), {
      db,
      bird,
      alert: async () => {},
    });

    expect(result).toEqual({ action: "ignored", reason: "unknown phone" });
    expect(db.store.messages).toHaveLength(0);
    expect(db.store.subscriptions.size).toBe(0);
    expect(bird.sends).toHaveLength(0);
  });

  it("stores and wakes on the whole message when the event carried only a preview", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();
    bird.messageBody = "Το πλήρες μήνυμα, όλες οι προτάσεις του.";

    const result = await handleInbound(
      inbound({ body: "Το πλήρες μήνυμα, όλες", bodyFromPreview: true }),
      { db, bird, alert: async () => {} },
    );

    expect(result.action).toBe("enqueued");
    expect(db.store.messages[0]).toMatchObject({
      body: "Το πλήρες μήνυμα, όλες οι προτάσεις του.",
    });
    expect([...db.store.queue.values()][0].events).toEqual([
      expect.objectContaining({ text: "Το πλήρες μήνυμα, όλες οι προτάσεις του." }),
    ]);
  });

  it("does not read a message back for a phone no reader has", async () => {
    const db = makeFakeDb();
    const bird = new FakeBird();
    bird.messageBody = "never read";

    const result = await handleInbound(
      inbound({ phone: "+306999999999", body: "cut…", bodyFromPreview: true }),
      { db, bird, alert: async () => {} },
    );

    expect(result).toEqual({ action: "ignored", reason: "unknown phone" });
    expect(bird.messageReads).toEqual([]);
  });

  it("enrolls a reader on first contact, profile seeded from preferences", async () => {
    (hasMainDb as jest.Mock).mockReturnValue(true);
    (findUserByPhone as jest.Mock).mockResolvedValue({ id: "user9", name: "Νίκος" });
    (citiesForUser as jest.Mock).mockResolvedValue([
      { cityId: "athens", cityName: "Αθήνα", topics: ["Πολεοδομία"], locations: ["Κυψέλη"] },
    ]);
    const db = makeFakeDb();

    const result = await handleInbound(inbound({ phone: "306999999999" }), {
      db,
      bird: new FakeBird(),
      alert: async () => {},
    });

    expect(result.action).toBe("enqueued");
    const sub = [...db.store.subscriptions.values()][0];
    expect(sub).toMatchObject({
      userId: "user9",
      origin: "inbound",
      status: "active",
      phone: "+306999999999",
      birdConversationId: "conv-1",
      userName: "Νίκος",
    });
    expect(String(sub.profileText)).toContain("Αθήνα");
  });

  it("a second message before the wake starts coalesces into the pending live row", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();
    const deps = { db, bird, alert: async () => {} };

    const first = await handleInbound(inbound({ birdMessageId: "bm-a", body: "Τι γίνεται με το μετρό στα Εξάρχεια;" }), deps);
    const second = await handleInbound(
      inbound({ birdMessageId: "bm-b", body: "Σόρρυ άκυρο — στην Κυψέλη εννοούσα" }),
      deps,
    );

    expect(first.action).toBe("enqueued");
    expect(second.action).toBe("enqueued");
    // ONE pending wake holding both messages — not a queue of two answers.
    expect(db.store.queue.size).toBe(1);
    const item = [...db.store.queue.values()][0];
    expect((item.events as Array<{ text?: string }>).map((e) => e.text)).toEqual([
      "Τι γίνεται με το μετρό στα Εξάρχεια;",
      "Σόρρυ άκυρο — στην Κυψέλη εννοούσα",
    ]);
    // Both inbound rows persisted — the conversation loses nothing.
    expect(db.store.messages.filter((m) => m.direction === "inbound")).toHaveLength(2);
  });

  it("a bare ΣΤΟΠ unsubscribes deterministically — no wake, confirmation sent", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();

    const result = await handleInbound(inbound({ body: " ΣΤΟΠ! " }), {
      db,
      bird,
      alert: async () => {},
    });

    expect(result).toEqual({ action: "stopped" });
    expect(db.store.queue.size).toBe(0);
    const sub = db.store.subscriptions.get("sub1")!;
    expect(sub.status).toBe("unsubscribed");
    expect(sub.unsubscribedAt).toBeInstanceOf(Date);
    // The decision lands as a model-less wake row; the reply rides its id.
    expect(db.store.wakes).toHaveLength(1);
    expect(db.store.wakes[0]).toMatchObject({ eventType: "user_message", decision: "send" });
    expect(db.store.wakes[0].model ?? null).toBeNull();
    expect(bird.sends).toHaveLength(1);
    expect(bird.sends[0].text).toBe(STOP_CONFIRMATION_TEXT);
    const reply = db.store.messages.find((m) => m.direction === "outbound")!;
    expect(reply.status).toBe("sent");
    expect(bird.sends[0].idempotencyKey).toBe(reply.id);
  });

  it("a ΣΤΟΠ suppresses queued outbound rows — only the confirmation survives", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    // A pending row waiting on the sweeper: without the suppression it
    // would deliver AFTER the reader said stop.
    db.store.messages.push({
      id: "held1",
      subscriptionId: "sub1",
      direction: "outbound",
      body: "Κρατημένη είδηση.",
      status: "pending",
      createdAt: new Date(),
    });
    const bird = new FakeBird();

    await handleInbound(inbound({ body: "ΣΤΟΠ" }), { db, bird, alert: async () => {} });

    const held = db.store.messages.find((m) => m.id === "held1")!;
    expect(held.status).toBe("suppressed");
    expect(held.failureReason).toBe("unsubscribed");
    // Exactly one send left the building: the confirmation.
    expect(bird.sends).toHaveLength(1);
    expect(bird.sends[0].text).toBe(STOP_CONFIRMATION_TEXT);
  });

  it("a repeated ΣΤΟΠ gets the already-unsubscribed reminder without touching state", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB, status: "unsubscribed", unsubscribedAt: new Date("2026-08-01") }],
    });
    const bird = new FakeBird();

    const result = await handleInbound(inbound({ body: "stop" }), {
      db,
      bird,
      alert: async () => {},
    });

    expect(result).toEqual({ action: "stopped" });
    const sub = db.store.subscriptions.get("sub1")!;
    expect(sub.unsubscribedAt).toEqual(new Date("2026-08-01"));
    expect(bird.sends[0].text).toBe(STOP_ALREADY_TEXT);
  });

  it("a normal message from an unsubscribed subscription still wakes the agent", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB, status: "unsubscribed", unsubscribedAt: new Date("2026-08-01") }],
    });

    const result = await handleInbound(inbound(), {
      db,
      bird: new FakeBird(),
      alert: async () => {},
    });

    expect(result.action).toBe("enqueued");
  });

  it("ignores a replayed birdMessageId", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    await db.notisMessage.create({
      data: { subscriptionId: "sub1", direction: "inbound", body: "x", birdMessageId: "bm-1" },
    });

    const result = await handleInbound(inbound(), {
      db,
      bird: new FakeBird(),
      alert: async () => {},
    });

    expect(result).toEqual({ action: "ignored", reason: "duplicate birdMessageId" });
    expect(db.store.queue.size).toBe(0);
  });

  it("ignores an existing subscription whose account is gone", async () => {
    (hasMainDb as jest.Mock).mockReturnValue(true);
    (mainDb as jest.Mock).mockReturnValue({
      notisUserRow: { findUnique: jest.fn(async () => null) },
    });
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();

    const result = await handleInbound(inbound(), { db, bird, alert: async () => {} });

    // The janitor purges the subscription; until then its number is nobody's.
    expect(result).toEqual({ action: "ignored", reason: "user no longer exists" });
    expect(db.store.messages).toHaveLength(0);
    expect(db.store.queue.size).toBe(0);
    expect(bird.sends).toHaveLength(0);
  });

  it("re-enrolls by userId when the phone changed — the message is served, not dropped", async () => {
    (hasMainDb as jest.Mock).mockReturnValue(true);
    (findUserByPhone as jest.Mock).mockResolvedValue({ id: "user1", name: "Μαρία" });
    const db = makeFakeDb({ subscriptions: [{ ...SUB, phone: "+306900000001" }] });

    const result = await handleInbound(inbound({ phone: "+306999999999", conversationId: "conv-9" }), {
      db,
      bird: new FakeBird(),
      alert: async () => {},
    });

    expect(result.action).toBe("enqueued");
    // Same subscription, refreshed identity — no duplicate row, no P2002.
    expect(db.store.subscriptions.size).toBe(1);
    const sub = db.store.subscriptions.get("sub1")!;
    expect(sub.phone).toBe("+306999999999");
    expect(sub.birdConversationId).toBe("conv-9");
  });

  it("refreshes birdConversationId when Bird opens a new conversation for the phone", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });

    await handleInbound(inbound({ conversationId: "conv-2" }), {
      db,
      bird: new FakeBird(),
      alert: async () => {},
    });

    expect(db.store.subscriptions.get("sub1")?.birdConversationId).toBe("conv-2");
  });
});

describe("inbound SMS for served phones", () => {
  it("a bare ΣΤΟΠ over SMS unsubscribes and confirms over SMS", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();

    const result = await handleSmsInbound(inbound({ body: "ΣΤΟΠ", channel: "sms" }), {
      db,
      bird,
      alert: async () => {},
    });

    expect(result).toEqual({ action: "stopped" });
    expect(db.store.subscriptions.get("sub1")!.status).toBe("unsubscribed");
    // Confirmation went out over SMS, not the WhatsApp conversation.
    expect(bird.smsSends).toHaveLength(1);
    expect(bird.smsSends[0].text).toBe(STOP_CONFIRMATION_TEXT);
    expect(bird.sends).toHaveLength(0);
    const reply = db.store.messages.find((m) => m.direction === "outbound")!;
    expect(reply.channel).toBe("sms");
    expect(reply.status).toBe("sent");
  });

  it("a normal SMS reply persists and wakes the agent", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();

    const result = await handleSmsInbound(
      inbound({ body: "Τι έγινε με το πάρκο;", channel: "sms" }),
      { db, bird, alert: async () => {} },
    );

    expect(result.action).toBe("enqueued");
    const stored = db.store.messages.find((m) => m.direction === "inbound")!;
    expect(stored.channel).toBe("sms");
    expect(db.store.queue.size).toBe(1);
  });

  it("ignores SMS from an unknown phone", async () => {
    const db = makeFakeDb({ subscriptions: [] });
    const bird = new FakeBird();

    const result = await handleSmsInbound(
      inbound({ body: "ΣΤΟΠ", channel: "sms", phone: "+306900000099" }),
      { db, bird, alert: async () => {} },
    );

    expect(result).toEqual({ action: "ignored", reason: "sms from an unknown phone" });
    expect(db.store.messages).toHaveLength(0);
    expect(bird.smsSends).toHaveLength(0);
  });

  it("a failed SMS delivery status alerts — there is no next channel", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        channel: "sms",
        body: "Νέα από τον δήμο.",
        birdMessageId: "bm-sms",
        status: "sent",
        railed: true,
      },
    });
    const bird = new FakeBird();
    const alerts: string[] = [];

    await handleOutboundStatus(
      inbound({ birdMessageId: "bm-sms", direction: "outbound", status: "failed" }),
      {
        db,
        bird,
        alert: async (m) => {
          alerts.push(m);
        },
      },
    );

    expect(alerts.some((m) => m.includes("SMS delivery failed"))).toBe(true);
    // No cascade: an SMS failure must not try to fire another SMS.
    expect(bird.smsSends).toHaveLength(0);
  });
});

describe("a failure the event does not explain", () => {
  it("reads the record back from Bird and stores its error as the reason", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB, status: "unsubscribed" }] });
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        body: "Νέα από τον δήμο.",
        birdMessageId: "bm-out",
        status: "sent",
        channel: "whatsapp",
      },
    });
    const bird = new FakeBird();
    bird.message = {
      id: "bm-out",
      status: "delivery_failed",
      error: { code: "unreachable", description: "Message undeliverable", meta_error_code: 131026 },
    };

    await handleOutboundStatus(inbound({ birdMessageId: "bm-out", direction: "outbound", status: "failed" }), {
      db,
      bird,
    });

    expect(bird.messageReads).toEqual([{ conversationId: "conv-1", messageId: "bm-out" }]);
    expect(db.store.messages[0]).toMatchObject({ status: "failed", failureReason: "131026: Message undeliverable" });
  });

  it("recognises a throttle from the record it read back, so no SMS goes out", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: [{ key: "proactivePaused", value: false }] });
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        body: "Νέα από τον δήμο.",
        birdMessageId: "bm-out",
        status: "sent",
        channel: "whatsapp",
        proactive: true,
        railed: true,
      },
    });
    const bird = new FakeBird();
    bird.message = { id: "bm-out", status: "failed", error: { code: "rate_limited", meta_error_code: 131048 } };
    const alerts: string[] = [];

    await handleOutboundStatus(inbound({ birdMessageId: "bm-out", direction: "outbound", status: "failed" }), {
      db,
      bird,
      alert: async (m) => {
        alerts.push(m);
      },
    });

    expect(db.store.messages[0]).toMatchObject({ status: "failed", failureReason: "131048" });
    expect(bird.smsSends).toHaveLength(0);
    expect(alerts.some((m) => m.includes("throttled"))).toBe(true);
  });

  it("does not overwrite a status that moved on while it was reading the record", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: [{ key: "proactivePaused", value: false }] });
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        body: "Νέα από τον δήμο.",
        birdMessageId: "bm-out",
        status: "sent",
        channel: "whatsapp",
        proactive: true,
        railed: true,
      },
    });
    const bird = new FakeBird();
    // A `delivered` event lands while this handler waits on Bird.
    const rowId = db.store.messages[0].id as string;
    bird.fetchMessage = async (input) => {
      bird.messageReads.push(input);
      await db.notisMessage.update({ where: { id: rowId }, data: { status: "delivered" } });
      return { id: "bm-out", status: "delivery_failed", error: { code: "unreachable" } };
    };

    const result = await handleOutboundStatus(
      inbound({ birdMessageId: "bm-out", direction: "outbound", status: "failed" }),
      { db, bird },
    );

    expect(result).toEqual({ action: "ignored", reason: "status moved during read-back" });
    expect(db.store.messages[0].status).toBe("delivered");
    expect(bird.smsSends).toHaveLength(0);
  });

  it("leaves the reason empty when the record says nothing either, and still falls back", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2026-03-11T10:00:00.000Z"));
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: [{ key: "proactivePaused", value: false }] });
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        body: "Νέα από τον δήμο.",
        birdMessageId: "bm-out",
        status: "sent",
        channel: "whatsapp",
        proactive: true,
        railed: true,
      },
    });
    const bird = new FakeBird();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    await handleOutboundStatus(inbound({ birdMessageId: "bm-out", direction: "outbound", status: "failed" }), {
      db,
      bird,
    });

    expect(db.store.messages[0]).toMatchObject({ status: "failed", failureReason: null });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no reason on the event or the record"));
    expect(bird.smsSends).toHaveLength(1);
    warn.mockRestore();
    jest.useRealTimers();
  });
});

describe("SMS fallback on failed proactive templates", () => {
  const LIVE = [{ key: "proactivePaused", value: false }];

  // Fake timers restore in afterEach, not inline: an assertion failure must
  // not leak a pinned clock into every later test in the file.
  afterEach(() => jest.useRealTimers());

  async function seedFailedCandidate(db: ReturnType<typeof makeFakeDb>, overrides: Row = {}) {
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        body: "Νέα από τον δήμο.",
        birdMessageId: "bm-out",
        status: "sent",
        channel: "whatsapp",
        proactive: true,
        railed: true,
        deliveryMode: "template",
        template: "demos_update_news",
        wakeId: "wake1",
        ...overrides,
      },
    });
  }

  const failedEvent = () =>
    inbound({ birdMessageId: "bm-out", direction: "outbound", status: "failed" });

  it("sends ONE SMS with the rendered shell when a live proactive template fails", async () => {
    // Pin the clock inside active hours: the fallback holds through quiet
    // hours, so on a real clock this test would fail every night.
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2026-03-11T10:00:00.000Z")); // 12:00 Athens
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: LIVE });
    await seedFailedCandidate(db);
    const bird = new FakeBird();

    await handleOutboundStatus(failedEvent(), { db, bird });

    expect(bird.smsSends).toHaveLength(1);
    expect(bird.smsSends[0].phone).toBe("+306900000001");
    expect(bird.smsSends[0].text).toContain("Νέα από τον δήμο σου:");
    expect(bird.smsSends[0].text).toContain("Νέα από τον δήμο.");
    expect(bird.smsSends[0].text).toContain("ΣΤΟΠ");
    const sms = db.store.messages.find((m) => m.channel === "sms")!;
    expect(sms).toMatchObject({ status: "sent", fallbackForId: "msg_1", proactive: true });

    // A replayed failure webhook cannot fire a second SMS: the progression
    // guard stops it, and the unique fallbackForId backstops even a direct
    // re-entry.
    await handleOutboundStatus(failedEvent(), { db, bird });
    expect(bird.smsSends).toHaveLength(1);
    expect(db.store.messages.filter((m) => m.channel === "sms")).toHaveLength(1);
  });

  it("a Meta throttle failure alerts and sends no SMS — the number was limited, not the reader", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2026-03-11T10:00:00.000Z"));
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: LIVE });
    await seedFailedCandidate(db);
    const bird = new FakeBird();
    const alerts: string[] = [];

    await handleOutboundStatus(
      inbound({
        birdMessageId: "bm-out",
        direction: "outbound",
        status: "failed",
        failureReason: "131048: Spam rate limit hit",
      }),
      {
        db,
        bird,
        alert: async (m) => {
          alerts.push(m);
        },
      },
    );

    expect(db.store.messages[0]).toMatchObject({ status: "failed", failureReason: "131048: Spam rate limit hit" });
    expect(bird.smsSends).toHaveLength(0);
    expect(db.store.messages.filter((m) => m.channel === "sms")).toHaveLength(0);
    expect(alerts.some((m) => m.includes("throttled") && m.includes("no SMS fallback"))).toBe(true);
  });

  it("holds the SMS through quiet hours instead of ringing at 03:00", async () => {
    // Bird redelivers hours-old status events, so a template that went out
    // correctly at 22:40 can fail in the middle of the night.
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2026-03-11T01:00:00.000Z")); // 03:00 Athens
    try {
      const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: LIVE });
      await seedFailedCandidate(db);
      const bird = new FakeBird();

      await handleOutboundStatus(failedEvent(), { db, bird });

      expect(bird.smsSends).toHaveLength(0);
      const sms = db.store.messages.find((m) => m.channel === "sms")!;
      // Written, not sent: the sweeper releases it after 09:00, and the
      // unique fallbackForId still stops a replayed webhook from queueing
      // a second one.
      expect(sms).toMatchObject({
        status: "pending",
        failureReason: SMS_HELD_FOR_QUIET_HOURS,
        fallbackForId: "msg_1",
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("pause blocks only railed fallbacks — a reply's rides through, raw", async () => {
    // Railed news while paused (the default): no fallback.
    const db1 = makeFakeDb({ subscriptions: [{ ...SUB }] });
    await seedFailedCandidate(db1, { birdMessageId: "bm-r" });
    const bird1 = new FakeBird();
    await handleOutboundStatus(
      inbound({ birdMessageId: "bm-r", direction: "outbound", status: "failed" }),
      { db: db1, bird: bird1 },
    );
    expect(bird1.smsSends).toHaveLength(0);

    // A freeform REPLY while paused: the conversation continues on its
    // second leg — raw body, no template shell, no footer.
    const db2 = makeFakeDb({ subscriptions: [{ ...SUB }] });
    await seedFailedCandidate(db2, {
      birdMessageId: "bm-f",
      deliveryMode: "freeform",
      template: null,
      proactive: false,
      railed: false,
    });
    const bird2 = new FakeBird();
    await handleOutboundStatus(
      inbound({ birdMessageId: "bm-f", direction: "outbound", status: "failed" }),
      { db: db2, bird: bird2 },
    );
    expect(bird2.smsSends).toHaveLength(1);
    expect(bird2.smsSends[0].text).toBe("Νέα από τον δήμο.");
    const fallback = db2.store.messages.find((m) => m.channel === "sms")!;
    expect(fallback.status).toBe("sent");
    expect(fallback.railed).toBe(false);
  });

  it("no fallback for an unsubscribed reader", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB, status: "unsubscribed", unsubscribedAt: new Date() }],
      settings: LIVE,
    });
    await seedFailedCandidate(db);
    const bird = new FakeBird();

    await handleOutboundStatus(failedEvent(), { db, bird });

    expect(bird.smsSends).toHaveLength(0);
  });

  it("an SMS send failure marks the row failed and alerts, and is never retried", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2026-03-11T10:00:00.000Z")); // 12:00 Athens
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: LIVE });
    await seedFailedCandidate(db);
    const bird = new FakeBird({ success: false, error: "sms rejected" });
    const alerts: string[] = [];

    await handleOutboundStatus(failedEvent(), {
      db,
      bird,
      alert: async (m) => {
        alerts.push(m);
      },
    });

    const sms = db.store.messages.find((m) => m.channel === "sms")!;
    expect(sms.status).toBe("failed");
    expect(alerts.some((m) => m.includes("SMS fallback failed"))).toBe(true);
  });
});

describe("resolveInboundBody", () => {
  const CUT = "Mou ehoun erthei dio emails gia theseis stathmefsis, kai";
  const FULL = `${CUT} tha ithela na mou stelneis mono ta megala themata.`;

  it("reads the message back when the event carried only Bird's preview", async () => {
    const bird = new FakeBird();
    bird.messageBody = FULL;
    const alert = jest.fn();

    const fields = await resolveInboundBody(
      inbound({ body: CUT, bodyFromPreview: true }),
      { db: makeFakeDb(), bird, alert },
      "sub1",
    );

    expect(fields.body).toBe(FULL);
    expect(fields.bodyFromPreview).toBe(false);
    expect(bird.messageReads).toEqual([{ conversationId: "conv-1", messageId: "bm-1" }]);
    expect(alert).not.toHaveBeenCalled();
  });

  it("leaves a full body alone and never calls Bird", async () => {
    const bird = new FakeBird();
    bird.messageBody = FULL;
    const fields = inbound();

    const resolved = await resolveInboundBody(fields, { db: makeFakeDb(), bird }, "sub1");

    expect(resolved).toBe(fields);
    expect(bird.messageReads).toEqual([]);
  });

  it("keeps the truncated preview and alerts when the read fails", async () => {
    const bird = new FakeBird();
    bird.messageBody = null;
    const alert = jest.fn();

    const fields = await resolveInboundBody(
      inbound({ body: CUT, bodyFromPreview: true }),
      { db: makeFakeDb(), bird, alert },
      "sub1",
    );

    expect(fields.body).toBe(CUT);
    expect(fields.bodyFromPreview).toBe(true);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toContain("bm-1");
  });

  it("alerts without calling Bird when the event names no message to read", async () => {
    const bird = new FakeBird();
    const alert = jest.fn();

    const fields = await resolveInboundBody(
      inbound({ body: CUT, bodyFromPreview: true, birdMessageId: undefined }),
      { db: makeFakeDb(), bird, alert },
      "sub1",
    );

    expect(fields.body).toBe(CUT);
    expect(bird.messageReads).toEqual([]);
    expect(alert).toHaveBeenCalledTimes(1);
    // The alert reaches Discord and the logs: it names the reader by subscription, never by number.
    expect(alert.mock.calls[0][0]).toContain("sub1");
    expect(alert.mock.calls[0][0]).not.toContain("6900000001");
  });
});

describe("handleOutboundStatus", () => {
  it("progresses a notis outbound message forward only", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    await db.notisMessage.create({
      data: {
        subscriptionId: "sub1",
        direction: "outbound",
        body: "x",
        birdMessageId: "bm-out",
        status: "sent",
      },
    });

    const up = await handleOutboundStatus(
      inbound({ birdMessageId: "bm-out", direction: "outbound", status: "delivered" }),
      { db, bird: new FakeBird() },
    );
    expect(up).toEqual({ action: "status-updated" });
    expect(db.store.messages[0].status).toBe("delivered");

    const regress = await handleOutboundStatus(
      inbound({ birdMessageId: "bm-out", direction: "outbound", status: "sent" }),
      { db, bird: new FakeBird() },
    );
    expect(regress.action).toBe("ignored");
    expect(db.store.messages[0].status).toBe("delivered");
  });

  it("ignores unknown birdMessageIds — those are the main app's sends", async () => {
    const db = makeFakeDb();
    const result = await handleOutboundStatus(
      inbound({ birdMessageId: "someone-elses", direction: "outbound", status: "delivered" }),
      { db, bird: new FakeBird() },
    );
    expect(result.action).toBe("ignored");
  });
});

describe("isForwardProgression", () => {
  it("orders pending → sent → delivered → read and absorbs terminal states", () => {
    expect(isForwardProgression("pending", "sent")).toBe(true);
    expect(isForwardProgression("sent", "read")).toBe(true);
    expect(isForwardProgression("delivered", "read")).toBe(true);
    expect(isForwardProgression("read", "delivered")).toBe(false);
    expect(isForwardProgression("failed", "sent")).toBe(false);
    expect(isForwardProgression("delivered", "sent")).toBe(false);
  });

  it("a stale failure replay cannot regress a delivered message", () => {
    expect(isForwardProgression("delivered", "failed")).toBe(false);
    // ...but a genuine failure before delivery still lands.
    expect(isForwardProgression("sent", "failed")).toBe(true);
    expect(isForwardProgression("pending", "failed")).toBe(true);
  });
});

describe("a phone the reader no longer has", () => {
  it("stays silent, so a stranger is not answered as the reader", async () => {
    // The subscription still matches its stored phone, but the account has
    // moved to a new number: whoever holds the old one now is not the reader,
    // and must not be served — or unsubscribed — as them.
    (hasMainDb as jest.Mock).mockReturnValue(true);
    (mainDb as jest.Mock).mockReturnValue({
      notisUserRow: {
        findUnique: async () => ({ phone: "+306999999999" }),
      },
    });
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const bird = new FakeBird();

    const result = await handleInbound(inbound({ phone: SUB.phone as string }), {
      db,
      bird,
      alert: async () => {},
    });

    expect(result.action).toBe("ignored");
    expect(bird.sends).toHaveLength(0);
    expect(db.store.wakes).toHaveLength(0);
  });

  it("canonicalizes a stored number that differs only by the leading +", async () => {
    (hasMainDb as jest.Mock).mockReturnValue(true);
    (mainDb as jest.Mock).mockReturnValue({
      notisUserRow: {
        findUnique: async () => ({ phone: "+306900000001" }),
      },
    });
    // The lookup accepts both forms, so this subscription is found — and the
    // stored value is what later sends address.
    const db = makeFakeDb({ subscriptions: [{ ...SUB, phone: "306900000001" }] });

    await handleInbound(inbound({ phone: "+306900000001" }), {
      db,
      bird: new FakeBird(),
      alert: async () => {},
    });

    expect([...db.store.subscriptions.values()][0].phone).toBe("+306900000001");
  });
});

describe("isForwardProgression — delivery is monotonic", () => {
  it("delivered stays delivered when a late failure event arrives", () => {
    // Bird redelivers events, and a retry of an earlier attempt can report a
    // failure after the handset already received the message. Rewriting that
    // into `failed` would make the panel — and any audit of "did it arrive?"
    // — lie about a delivered message.
    expect(isForwardProgression("delivered", "failed")).toBe(false);
    expect(isForwardProgression("read", "failed")).toBe(false);
  });

  it("still lets a sent message turn out to have failed", () => {
    expect(isForwardProgression("sent", "failed")).toBe(true);
    expect(isForwardProgression("pending", "failed")).toBe(true);
  });

  it("keeps the happy path moving forward only", () => {
    expect(isForwardProgression("sent", "delivered")).toBe(true);
    expect(isForwardProgression("delivered", "read")).toBe(true);
    expect(isForwardProgression("read", "delivered")).toBe(false);
  });
});

