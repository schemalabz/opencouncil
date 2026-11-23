import { FIXED_NOW, FakeAnthropic, makeDeps, meetingEvent, toolUse } from "../../agent/__tests__/helpers";
import type { AnthropicLike, ModelRequest } from "@/agent/types";
import { MAX_ATTEMPTS, type ClaimedItem } from "../queue-core";
import { PROACTIVE_PAUSED_KEY } from "../settings";
import { MAX_OPEN_COMMITMENTS, processItem, resendStalePendingMessages } from "../queue";
import { type Row, makeFakeDb } from "./fake-db";
import { FakeBird } from "./fake-bird";

/**
 * processItem against an in-memory Prisma fake: the shell's ordering
 * invariants are what's under test — runWake itself has its own suite.
 * Reactive wakes deliver INCREMENTALLY (each send goes out mid-loop, the
 * wake row adopts the rows at persistence); everything else keeps the old
 * order (wake committed before Bird, idempotency key = message id,
 * failure → pending retry with Bird untouched).
 */


const SUB: Row = {
  id: "sub1",
  userId: "user1",
  phone: "+306900000001",
  status: "active",
  origin: "inbound",
  unsubscribedAt: null,
  birdConversationId: "conv-1",
  profileText: "Μένει στην Κυψέλη.",
  userName: "Μαρία",
};

const ITEM: ClaimedItem = {
  id: "q1",
  subscriptionId: "sub1",
  lane: "live",
  events: [{ type: "user_message", at: "2026-03-10T10:00:00.000Z", text: "Τι ψηφίστηκε χθες;" }],
  attempts: 1,
};

const sendTurn = [
  {
    content: [
      toolUse("t1", "send_message", { text: "Η απάντηση." }),
      toolUse("t2", "finish_wake", { rationale: "Ρώτησε και απάντησα." }),
    ],
    stop_reason: "tool_use",
  },
];

function seedClaim(db: ReturnType<typeof makeFakeDb>, attempts = 1) {
  db.store.queue.set("q1", { id: "q1", status: "running", attempts });
}

/** A model that answers one silent turn and reports web searches on it. */
function searchingModel(searches: number): AnthropicLike {
  return {
    async create(_params: ModelRequest) {
      return {
        content: [toolUse("t1", "finish_wake", { rationale: "Τίποτα άξιο." })],
        stop_reason: "tool_use",
        usage: {
          input_tokens: 1000,
          output_tokens: 100,
          server_tool_use: { web_search_requests: searches },
        },
      };
    },
  };
}

const DO_NOT_FAKE = [
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "setImmediate",
  "nextTick",
  "queueMicrotask",
] as const;

// processItem's pre-model quiet check and resendStalePendingMessages both read
// the wall clock, so an unpinned suite passes by day and fails between 23:00
// and 09:00 Athens. Pin it to FIXED_NOW — 12:00 Athens, the instant the
// fixtures above are already dated at.
beforeEach(() => {
  jest.useFakeTimers({ now: FIXED_NOW, doNotFake: [...DO_NOT_FAKE] });
});
afterEach(() => {
  jest.useRealTimers();
});

describe("processItem", () => {
  it("alerts when a proactive wake searches the web — the prompt reserves search for a question", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB }],
      settings: [{ key: PROACTIVE_PAUSED_KEY, value: false }],
    });
    seedClaim(db);
    const alerts: string[] = [];

    await processItem(
      { ...ITEM, events: [meetingEvent()] },
      {
        db,
        bird: new FakeBird(),
        deps: makeDeps(searchingModel(2)),
        alert: async (m) => {
          alerts.push(m);
        },
      },
    );

    expect(alerts).toEqual([expect.stringContaining("ran 2 web search(es)")]);
    // The cost of those searches is on the wake row either way.
    expect(db.store.wakes[0].costUsd).toBeCloseTo(0.02 + 1000 * 2e-6 + 100 * 10e-6, 10);
  });

  it("stays quiet when a reactive wake searches", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const alerts: string[] = [];

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      deps: makeDeps(searchingModel(1)),
      alert: async (m) => {
        alerts.push(m);
      },
    });

    expect(alerts).toHaveLength(0);
  });

  it("delivers the reply mid-wake, then persists the wake and adopts the rows", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird();
    const alerts: string[] = [];

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(new FakeAnthropic(sendTurn)),
      alert: async (m) => {
        alerts.push(m);
      },
    });

    // Everything committed, then exactly one Bird call.
    expect(db.store.wakes).toHaveLength(1);
    expect(db.store.queue.get("q1")?.status).toBe("done");
    expect(bird.sends).toHaveLength(1);

    const outbound = db.store.messages.find((m) => m.direction === "outbound")!;
    expect(bird.sends[0]).toEqual({
      conversationId: "conv-1",
      text: "Η απάντηση.",
      idempotencyKey: outbound.id,
    });
    expect(outbound.status).toBe("sent");
    expect(outbound.birdMessageId).toBe("bird-1");
    expect(outbound.deliveryMode).toBe("freeform");

    // Incremental ordering: the reader has the message BEFORE the wake row
    // exists, and the wake adopts the row at persistence.
    const sendIndex = db.calls.indexOf("message-created:outbound");
    expect(sendIndex).toBeLessThan(db.calls.indexOf("wake-created"));
    expect(outbound.wakeId).toBe(db.store.wakes[0].id);
    expect(alerts).toHaveLength(0);
  });

  it("finalizes fail-forward when the model errors after a delivery", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird();
    const alerts: string[] = [];

    await processItem(ITEM, {
      db,
      bird,
      // Turn 1 sends without finish_wake; turn 2 does not exist, so the
      // model call throws mid-wake — after the reader already got a message.
      deps: makeDeps(
        new FakeAnthropic([
          {
            content: [toolUse("t1", "send_message", { text: "Πρώτο μισό." })],
            stop_reason: "tool_use",
          },
        ]),
      ),
      alert: async (m) => {
        alerts.push(m);
      },
    });

    // Re-running the model after a real delivery risks a duplicate answer,
    // so the error finalizes the wake with what it has instead of retrying.
    expect(bird.sends).toHaveLength(1);
    expect(db.store.wakes).toHaveLength(1);
    const wake = db.store.wakes[0];
    expect(wake.decision).toBe("send");
    expect(
      (wake.outcome as { partialDeliveryError?: string }).partialDeliveryError,
    ).toContain("exhausted");
    expect(db.store.queue.get("q1")?.status).toBe("done");
    const outbound = db.store.messages.find((m) => m.direction === "outbound")!;
    expect(outbound.status).toBe("sent");
    expect(outbound.wakeId).toBe(wake.id);
    expect(alerts.some((m) => m.includes("partial delivery"))).toBe(true);
  });

  it("returns the item to pending when the wake throws — Bird untouched, nothing persisted", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird();

    await processItem(ITEM, {
      db,
      bird,
      // Zero scripted turns: the model call itself blows up.
      deps: makeDeps(new FakeAnthropic([])),
      alert: async () => {},
    });

    expect(db.store.wakes).toHaveLength(0);
    expect(bird.sends).toHaveLength(0);
    const item = db.store.queue.get("q1");
    expect(item?.status).toBe("pending");
    expect(String(item?.lastError)).toContain("exhausted");
  });

  it("fails terminally past MAX_ATTEMPTS without running the model", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db, MAX_ATTEMPTS + 1);
    const anthropic = new FakeAnthropic(sendTurn);
    const alerts: string[] = [];

    await processItem(
      { ...ITEM, attempts: MAX_ATTEMPTS + 1 },
      { db, bird: new FakeBird(), deps: makeDeps(anthropic), alert: async (m) => { alerts.push(m); } },
    );

    expect(db.store.queue.get("q1")?.status).toBe("failed");
    expect(anthropic.requests).toHaveLength(0);
    expect(alerts).toHaveLength(1);
  });

  it("applies an unsubscribe outcome to the subscription", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const turns = [
      {
        content: [
          toolUse("t1", "unsubscribe_user", { reason: "Το ζήτησε." }),
          toolUse("t2", "finish_wake", { rationale: "Έφυγε, τον άφησα." }),
        ],
        stop_reason: "tool_use",
      },
    ];

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      deps: makeDeps(new FakeAnthropic(turns)),
      alert: async () => {},
    });

    const sub = db.store.subscriptions.get("sub1")!;
    expect(sub.status).toBe("unsubscribed");
    expect(sub.unsubscribedAt).toBeInstanceOf(Date);
    expect(db.store.queue.get("q1")?.status).toBe("done");
  });

  it("marks the message failed and alerts when the Bird send fails — the wake stays committed", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird({ success: false, error: "window closed" });
    const alerts: string[] = [];

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(new FakeAnthropic(sendTurn)),
      alert: async (m) => {
        alerts.push(m);
      },
    });

    expect(db.store.wakes).toHaveLength(1);
    expect(db.store.queue.get("q1")?.status).toBe("done");
    const outbound = db.store.messages.find((m) => m.direction === "outbound")!;
    expect(outbound.status).toBe("failed");
    expect(alerts.some((m) => m.includes("window closed"))).toBe(true);
  });

  it("keeps the message pending on a transient Bird failure — the sweeper retries it", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird({ success: false, retryable: true, error: "503 from Bird" });
    const alerts: string[] = [];

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(new FakeAnthropic(sendTurn)),
      alert: async (m) => {
        alerts.push(m);
      },
    });

    const outbound = db.store.messages.find((m) => m.direction === "outbound")!;
    // Still pending with the reason recorded: resendStalePendingMessages
    // will retry it under the same idempotency key.
    expect(outbound.status).toBe("pending");
    expect(outbound.failureReason).toBe("503 from Bird");
    expect(alerts).toHaveLength(0);
  });

  it("an unsubscribe wake suppresses other pending outbound rows, not its own goodbye", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    // A stale pending row from an earlier wake — the kind the sweeper would
    // otherwise retry and deliver after the reader said goodbye.
    db.store.messages.push({
      id: "stale1",
      subscriptionId: "sub1",
      direction: "outbound",
      body: "Παλιά είδηση.",
      status: "pending",
      createdAt: new Date("2026-03-10T09:00:00.000Z"),
    });
    const bird = new FakeBird();

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(
        new FakeAnthropic([
          {
            content: [
              toolUse("t1", "unsubscribe_user", { reason: "το ζήτησε" }),
              toolUse("t2", "send_message", { text: "Εντάξει, σταματώ. Γεια!" }),
              toolUse("t3", "finish_wake", { rationale: "Ζήτησε διαγραφή." }),
            ],
            stop_reason: "tool_use",
          },
        ]),
      ),
      alert: async () => {},
    });

    const stale = db.store.messages.find((m) => m.id === "stale1")!;
    expect(stale.status).toBe("suppressed");
    expect(stale.failureReason).toBe("unsubscribed");
    // The goodbye itself went out — the reader gets the confirmation.
    const goodbye = db.store.messages.find((m) => m.body === "Εντάξει, σταματώ. Γεια!")!;
    expect(goodbye.status).toBe("sent");
  });

  it("absorbs a correction that queued while the wake was claimed — one answer, both bubbles", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    // The correction arrived after q1 was claimed: live-lane coalescing
    // could not append (q1 is running), so it created its own pending row.
    db.store.queue.set("q2", {
      id: "q2",
      subscriptionId: "sub1",
      lane: "live",
      status: "pending",
      attempts: 0,
      events: [
        {
          type: "user_message",
          at: "2026-03-10T10:00:20.000Z",
          text: "Σόρρυ άκυρο — στην Κυψέλη εννοούσα",
        },
      ],
      runAfter: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const bird = new FakeBird();

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(
        new FakeAnthropic([
          {
            content: [
              toolUse("t1", "send_message", { text: "Για την Κυψέλη λοιπόν..." }),
              toolUse("t2", "finish_wake", { rationale: "Απάντησα στη διόρθωση." }),
            ],
            stop_reason: "tool_use",
          },
        ]),
      ),
      alert: async () => {},
    });

    // The correction's own wake was consumed — no second answer coming.
    expect(db.store.queue.get("q2")?.status).toBe("done");
    expect(db.store.queue.get("q1")?.status).toBe("done");
    // One wake, both reader messages on its record.
    expect(db.store.wakes).toHaveLength(1);
    const wake = db.store.wakes[0];
    expect(Array.isArray(wake.events)).toBe(true);
    expect((wake.events as Array<{ text?: string }>).map((e) => e.text)).toEqual([
      "Τι ψηφίστηκε χθες;",
      "Σόρρυ άκυρο — στην Κυψέλη εννοούσα",
    ]);
    expect(bird.sends).toHaveLength(1);
    expect(bird.sends[0].text).toBe("Για την Κυψέλη λοιπόν...");
  });

  it("answers over SMS when WhatsApp cannot carry the reply", async () => {
    // The reader is SMS-only: their WhatsApp conversation never existed
    // (cold template failed once; they reached us via the SMS fallback).
    const db = makeFakeDb({ subscriptions: [{ ...SUB, birdConversationId: null }] });
    seedClaim(db);
    const bird = new FakeBird();

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(new FakeAnthropic(sendTurn)),
      alert: async () => {},
    });

    // The WhatsApp leg failed; the SMS leg carried the answer, raw.
    expect(bird.sends).toHaveLength(0);
    expect(bird.smsSends).toHaveLength(1);
    expect(bird.smsSends[0].text).toBe("Η απάντηση.");
    const whatsappRow = db.store.messages.find(
      (m) => m.direction === "outbound" && m.channel === "whatsapp",
    )!;
    expect(whatsappRow.status).toBe("failed");
    const smsRow = db.store.messages.find((m) => m.channel === "sms")!;
    expect(smsRow.status).toBe("sent");
    expect(smsRow.fallbackForId).toBe(whatsappRow.id);
    // The wake completed normally — the reader got their answer.
    expect(db.store.wakes).toHaveLength(1);
    expect(db.store.queue.get("q1")?.status).toBe("done");
  });

  it("re-enqueues absorbed messages when the wake fails before any delivery", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    // The correction queued while q1 was claimed.
    db.store.queue.set("q2", {
      id: "q2",
      subscriptionId: "sub1",
      lane: "live",
      status: "pending",
      attempts: 0,
      events: [
        { type: "user_message", at: "2026-03-10T10:00:20.000Z", text: "Διόρθωση." },
      ],
      runAfter: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const bird = new FakeBird();

    // Zero scripted turns: turn 0 absorbs q2, then the model call throws.
    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(new FakeAnthropic([])),
      alert: async () => {},
    });

    // Nothing was delivered, no wake landed — and the absorbed correction
    // is back in a pending row instead of dying as done.
    expect(bird.sends).toHaveLength(0);
    expect(db.store.wakes).toHaveLength(0);
    const pendingTexts = [...db.store.queue.values()]
      .filter((q) => q.lane === "live" && q.status === "pending")
      .flatMap((q) => (q.events as Array<{ text?: string }>).map((e) => e.text));
    expect(pendingTexts).toContain("Διόρθωση.");
    // The original item retries on its own row (failItem re-pended it).
    expect(db.store.queue.get("q1")?.status).toBe("pending");
  });

  it("stops sending the moment the reader unsubscribes mid-wake", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird();
    const inner = new FakeAnthropic([
      {
        content: [toolUse("t1", "send_message", { text: "Πρώτο." })],
        stop_reason: "tool_use",
      },
      {
        content: [
          toolUse("t2", "send_message", { text: "Δεύτερο." }),
          toolUse("t3", "finish_wake", { rationale: "Τέλος." }),
        ],
        stop_reason: "tool_use",
      },
    ]);
    let calls = 0;
    const stopping = {
      create: async (params: Parameters<typeof inner.create>[0]) => {
        calls++;
        if (calls === 2) {
          // Bare ΣΤΟΠ landed between turns: the handler flips the status.
          db.store.subscriptions.get("sub1")!.status = "unsubscribed";
        }
        return inner.create(params);
      },
    };

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(stopping),
      alert: async () => {},
    });

    // The second send never left and never even created a row: the deliver
    // closure re-reads the subscription at the send instant.
    expect(bird.sends).toHaveLength(1);
    expect(bird.sends[0].text).toBe("Πρώτο.");
    expect(db.store.messages.filter((m) => m.direction === "outbound")).toHaveLength(1);
  });

  it("a claim lost BEFORE the first turn aborts cleanly — nothing is sent", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    // The reclaimer bumped attempts: this worker's fence no longer matches,
    // and the turn-0 heartbeat notices before any model call or delivery.
    db.store.queue.set("q1", { id: "q1", status: "running", attempts: ITEM.attempts + 1 });
    const bird = new FakeBird();

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(new FakeAnthropic(sendTurn)),
      alert: async () => {},
    });

    expect(bird.sends).toHaveLength(0);
    expect(db.store.wakes).toHaveLength(0);
    expect(db.store.queue.get("q1")?.status).toBe("running");
    expect(db.store.queue.get("q1")?.attempts).toBe(ITEM.attempts + 1);
  });

  it("a claim lost AFTER a delivery finalizes fail-forward — bytes stay delivered, with an alert", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const bird = new FakeBird();
    const alerts: string[] = [];
    // Two turns; the reclaimer steals the claim between them.
    const inner = new FakeAnthropic([
      {
        content: [toolUse("t1", "send_message", { text: "Πρώτο μισό." })],
        stop_reason: "tool_use",
      },
      {
        content: [toolUse("t2", "finish_wake", { rationale: "Τέλος." })],
        stop_reason: "tool_use",
      },
    ]);
    let calls = 0;
    const stealing = {
      create: async (params: Parameters<typeof inner.create>[0]) => {
        calls++;
        if (calls === 2) {
          // Reclaim between turn 1 (delivered) and turn 2.
          db.store.queue.set("q1", {
            id: "q1",
            status: "running",
            attempts: ITEM.attempts + 1,
          });
        }
        return inner.create(params);
      },
    };

    await processItem(ITEM, {
      db,
      bird,
      deps: makeDeps(stealing),
      alert: async (m) => {
        alerts.push(m);
      },
    });

    // The heartbeat caught the loss at turn 2, fail-forward finalized, and
    // the persist's completeItem fence threw ClaimLostError: no wake row,
    // the reclaimer's row untouched, but the delivered byte stands and the
    // operator hears about the possible double answer.
    expect(bird.sends).toHaveLength(1);
    expect(db.store.wakes).toHaveLength(0);
    expect(db.store.queue.get("q1")?.attempts).toBe(ITEM.attempts + 1);
    const outbound = db.store.messages.find((m) => m.direction === "outbound")!;
    expect(outbound.status).toBe("sent");
    expect(outbound.wakeId ?? null).toBeNull();
    expect(alerts.some((m) => m.includes("lost its claim"))).toBe(true);
  });
});

/**
 * The sweeper re-sends rows that stayed pending, which means it delivers
 * long after the wake decided to. The rails have to hold at THAT moment,
 * not only at the send boundary.
 */
describe("resendStalePendingMessages", () => {
  const stalePendingProactive = (overrides: Row = {}): Row => ({
    id: "m-stale",
    subscriptionId: "sub1",
    direction: "outbound",
    body: "Νέα από τον δήμο σου.",
    channel: "whatsapp",
    proactive: true,
    railed: true,
    deliveryMode: "template",
    template: "demos_update_news",
    status: "pending",
    failureReason: null,
    createdAt: new Date(Date.now() - 10 * 60_000),
    ...overrides,
  });

  it("re-sends a stale proactive row when the rails still allow it", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }], settings: [{ key: "proactivePaused", value: false }] });
    db.store.messages.push(stalePendingProactive());
    const bird = new FakeBird();

    await resendStalePendingMessages({ db, bird, alert: async () => {} });

    expect(bird.templateSends).toHaveLength(1);
    expect(db.store.messages[0].status).toBe("sent");
  });

  it("suppresses instead of sending when the reader unsubscribed after the row was written", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB, status: "unsubscribed", unsubscribedAt: new Date() }],
      settings: [{ key: "proactivePaused", value: false }],
    });
    db.store.messages.push(stalePendingProactive());
    const bird = new FakeBird();

    await resendStalePendingMessages({ db, bird, alert: async () => {} });

    expect(bird.templateSends).toHaveLength(0);
    expect(db.store.messages[0].status).toBe("suppressed");
    expect(db.store.messages[0].failureReason).toBe("unsubscribed");
  });

  it("suppresses instead of sending while the kill switch is closed", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB }],
      settings: [{ key: "proactivePaused", value: true }],
    });
    db.store.messages.push(stalePendingProactive());
    const bird = new FakeBird();

    await resendStalePendingMessages({ db, bird, alert: async () => {} });

    expect(bird.templateSends).toHaveLength(0);
    expect(db.store.messages[0].status).toBe("suppressed");
    expect(db.store.messages[0].failureReason).toBe("paused");
  });

  it("still re-sends a reactive reply — no rail applies to it", async () => {
    const db = makeFakeDb({
      subscriptions: [{ ...SUB }],
      settings: [{ key: "proactivePaused", value: true }],
    });
    // railed: false is the stamp a reactive reply carries from creation —
    // freeform mode alone no longer implies it.
    db.store.messages.push(
      stalePendingProactive({
        proactive: false,
        railed: false,
        deliveryMode: "freeform",
        template: null,
      }),
    );
    const bird = new FakeBird();

    await resendStalePendingMessages({ db, bird, alert: async () => {} });

    expect(bird.sends).toHaveLength(1);
    expect(db.store.messages[0].status).toBe("sent");
  });
});

describe("commitments", () => {
  const finishWith = (calls: Array<ReturnType<typeof toolUse>>) => [
    { content: calls, stop_reason: "tool_use" as const },
  ];

  it("records and resolves inside the wake's own transaction", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    db.store.commitments.push({
      id: "old",
      subscriptionId: "sub1",
      slug: "palia",
      what: "Παλιά υπόσχεση.",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
      resolvedAt: null,
    });
    seedClaim(db);

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      deps: makeDeps(
        new FakeAnthropic(
          finishWith([
            toolUse("t1", "resolve_commitment", { slug: "palia" }),
            toolUse("t2", "record_commitment", { slug: "nea", what: "Νέα υπόσχεση." }),
            toolUse("t3", "send_message", { text: "Εντάξει." }),
            toolUse("t4", "finish_wake", {
              rationale: "Έκλεισα τη μία, άνοιξα την άλλη.",
              learnedSomethingLasting: false,
              promisedFollowUp: true,
            }),
          ]),
        ),
      ),
    });

    const byslug = Object.fromEntries(db.store.commitments.map((c) => [c.slug, c]));
    expect(byslug.palia.resolvedAt).toBeInstanceOf(Date);
    expect(byslug.nea.resolvedAt).toBeNull();
    expect(byslug.nea.what).toBe("Νέα υπόσχεση.");
  });

  it("re-recording a resolved slug reopens it and keeps its age", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    const born = new Date("2026-03-01T00:00:00.000Z");
    db.store.commitments.push({
      id: "c1",
      subscriptionId: "sub1",
      slug: "metro",
      what: "Παλιό κείμενο.",
      createdAt: born,
      resolvedAt: new Date("2026-03-05T00:00:00.000Z"),
    });
    seedClaim(db);

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      deps: makeDeps(
        new FakeAnthropic(
          finishWith([
            toolUse("t1", "record_commitment", { slug: "metro", what: "Το ξαναρώτησε." }),
            toolUse("t2", "send_message", { text: "Θα το δω." }),
            toolUse("t3", "finish_wake", {
              rationale: "Το ξανάνοιξε.",
              learnedSomethingLasting: false,
              promisedFollowUp: true,
            }),
          ]),
        ),
      ),
    });

    const row = db.store.commitments[0];
    expect(row.resolvedAt).toBeNull();
    expect(row.what).toBe("Το ξαναρώτησε.");
    expect(row.createdAt).toEqual(born);
  });

  it("caps the open list at five, evicting the oldest", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    for (let i = 0; i < MAX_OPEN_COMMITMENTS; i++) {
      db.store.commitments.push({
        id: `c${i}`,
        subscriptionId: "sub1",
        slug: `slug${i}`,
        what: `Υπόσχεση ${i}.`,
        createdAt: new Date(Date.UTC(2026, 2, i + 1)),
        resolvedAt: null,
      });
    }
    seedClaim(db);

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      deps: makeDeps(
        new FakeAnthropic(
          finishWith([
            toolUse("t1", "record_commitment", { slug: "ekti", what: "Η έκτη." }),
            toolUse("t2", "send_message", { text: "Το κρατάω." }),
            toolUse("t3", "finish_wake", {
              rationale: "Έκτη υπόσχεση.",
              learnedSomethingLasting: false,
              promisedFollowUp: true,
            }),
          ]),
        ),
      ),
    });

    const open = db.store.commitments.filter((c) => c.resolvedAt === null);
    expect(open).toHaveLength(MAX_OPEN_COMMITMENTS);
    // The oldest lost its place; the newest kept it.
    expect(open.map((c) => c.slug)).not.toContain("slug0");
    expect(open.map((c) => c.slug)).toContain("ekti");
  });

  it("re-recording an old slug does not let the cap evict the promise just made", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    // Five open promises, plus a sixth slug resolved long ago — the oldest row
    // of all. Re-recording it reopens it, and a createdAt-ordered eviction
    // would pick exactly that row.
    db.store.commitments.push({
      id: "ancient",
      subscriptionId: "sub1",
      slug: "metro",
      what: "Παλιό κείμενο.",
      createdAt: new Date(Date.UTC(2026, 0, 1)),
      resolvedAt: new Date(Date.UTC(2026, 1, 1)),
    });
    for (let i = 0; i < MAX_OPEN_COMMITMENTS; i++) {
      db.store.commitments.push({
        id: `c${i}`,
        subscriptionId: "sub1",
        slug: `slug${i}`,
        what: `Υπόσχεση ${i}.`,
        createdAt: new Date(Date.UTC(2026, 2, i + 1)),
        resolvedAt: null,
      });
    }
    seedClaim(db);

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      deps: makeDeps(
        new FakeAnthropic(
          finishWith([
            toolUse("t1", "record_commitment", { slug: "metro", what: "Το ξαναρώτησε." }),
            toolUse("t2", "send_message", { text: "Το κρατάω." }),
            toolUse("t3", "finish_wake", {
              rationale: "Το ξανάνοιξε.",
              learnedSomethingLasting: false,
              promisedFollowUp: true,
            }),
          ]),
        ),
      ),
    });

    const open = db.store.commitments.filter((c) => c.resolvedAt === null);
    // The reopened promise survives; the cap is still honoured by dropping the
    // oldest of the others instead.
    expect(open.map((c) => c.slug)).toContain("metro");
    expect(open).toHaveLength(MAX_OPEN_COMMITMENTS);
    expect(open.map((c) => c.slug)).not.toContain("slug0");
  });

  it("an unsubscribe closes every open promise — none outlives the reader", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    db.store.commitments.push({
      id: "c1",
      subscriptionId: "sub1",
      slug: "anoikti",
      what: "Ανοιχτή υπόσχεση.",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
      resolvedAt: null,
    });
    seedClaim(db);

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      deps: makeDeps(
        new FakeAnthropic(
          finishWith([
            toolUse("t1", "send_message", { text: "Γεια σου." }),
            toolUse("t2", "unsubscribe_user", { reason: "το ζήτησε" }),
            toolUse("t3", "finish_wake", {
              rationale: "Απεγγραφή.",
              learnedSomethingLasting: false,
              promisedFollowUp: false,
            }),
          ]),
        ),
      ),
    });

    expect(db.store.commitments[0].resolvedAt).toBeInstanceOf(Date);
  });
});

describe("support requests", () => {
  const UNHAPPY: ClaimedItem = {
    ...ITEM,
    events: [{ type: "user_message", at: "2026-03-10T10:00:00.000Z", text: "Γιατί μου στέλνετε μηνύματα;" }],
  };
  const turn = (calls: Array<ReturnType<typeof toolUse>>) => [
    { content: calls, stop_reason: "tool_use" as const },
  ];
  let logs: string[] = [];
  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    logs = [];
    logSpy = jest.spyOn(console, "log").mockImplementation((line: string) => {
      logs.push(line);
    });
  });
  afterEach(() => logSpy.mockRestore());
  const openRow = (overrides: Row = {}): Row => ({
    id: "sr_old",
    subscriptionId: "sub1",
    wakeId: null,
    kind: "contact",
    status: "open",
    summary: "Θέλει να μιλήσει με άνθρωπο.",
    readerWords: "Θέλω να μιλήσω με κάποιον.",
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    updatedAt: new Date("2026-03-01T00:00:00.000Z"),
    withdrawnAt: null,
    closedAt: null,
    ...overrides,
  });

  it("files a row with the reader's own words, then announces it after the commit", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const notes: string[] = [];
    let rowsAtNotify = -1;
    let wakesAtNotify = -1;

    await processItem(UNHAPPY, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      notify: async (m) => {
        notes.push(m);
        rowsAtNotify = db.store.supportRequests.length;
        wakesAtNotify = db.store.wakes.length;
      },
      deps: makeDeps(
        new FakeAnthropic(
          turn([
            toolUse("t1", "open_support_request", {
              kind: "dissatisfaction",
              summary: "Ενοχλείται από τα μηνύματα.",
            }),
            toolUse("t2", "send_message", { text: "Το βλέπει η ομάδα του OpenCouncil." }),
            toolUse("t3", "finish_wake", { decision: "send", rationale: "Δυσαρέσκεια." }),
          ]),
        ),
      ),
    });

    expect(db.store.supportRequests).toHaveLength(1);
    const row = db.store.supportRequests[0];
    expect(row).toMatchObject({
      subscriptionId: "sub1",
      kind: "dissatisfaction",
      status: "open",
      summary: "Ενοχλείται από τα μηνύματα.",
      readerWords: "Γιατί μου στέλνετε μηνύματα;",
      wakeId: db.store.wakes[0].id,
    });
    // The line goes out after the transaction committed both rows.
    expect(rowsAtNotify).toBe(1);
    expect(wakesAtNotify).toBe(1);
    expect(notes).toEqual([
      "Νέο αίτημα υποστήριξης (δυσαρέσκεια): https://notis.test/admin/conversations/sub1",
    ]);
    // No personal data leaves for the webhook: no name, phone, words or summary.
    for (const pii of ["Μαρία", "+306900000001", "μηνύματα", "Ενοχλείται"]) {
      expect(notes[0]).not.toContain(pii);
    }
    // The app log gets the event, never the reader's name, phone or words.
    expect(logs).toEqual(["[notis:support] request opened for sub1"]);
  });

  it("shows the open request to the model and updates the same row", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    db.store.supportRequests.push(openRow());
    seedClaim(db);
    const notes: string[] = [];
    const fake = new FakeAnthropic(
      turn([
        toolUse("t1", "open_support_request", {
          kind: "dissatisfaction",
          summary: "Θέλει άνθρωπο και τώρα είναι και ενοχλημένος.",
        }),
        toolUse("t2", "send_message", { text: "Το έχει ήδη η ομάδα." }),
        toolUse("t3", "finish_wake", { decision: "send", rationale: "Ενημέρωση αιτήματος." }),
      ]),
    );

    await processItem(UNHAPPY, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      notify: async (m) => {
        notes.push(m);
      },
      deps: makeDeps(fake),
    });

    const userTurn = JSON.stringify(fake.requests[0].messages);
    expect(userTurn).toContain(
      "OPEN since Κυριακή 01/03/2026, πριν 9 ημέρες (contact): Θέλει να μιλήσει με άνθρωπο.",
    );
    expect(db.store.supportRequests).toHaveLength(1);
    expect(db.store.supportRequests[0]).toMatchObject({
      id: "sr_old",
      kind: "dissatisfaction",
      summary: "Θέλει άνθρωπο και τώρα είναι και ενοχλημένος.",
      readerWords: "Θέλω να μιλήσω με κάποιον.\nΓιατί μου στέλνετε μηνύματα;",
      status: "open",
    });
    expect(notes).toEqual([expect.stringContaining("Ενημερώθηκε το αίτημα υποστήριξης")]);
  });

  it("withdraws the open row and announces it", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    db.store.supportRequests.push(openRow());
    seedClaim(db);
    const notes: string[] = [];

    await processItem(
      {
        ...ITEM,
        events: [{ type: "user_message", at: "2026-03-10T10:00:00.000Z", text: "Δεν χρειάζεται να με πάρετε." }],
      },
      {
        db,
        bird: new FakeBird(),
        alert: async () => {},
        notify: async (m) => {
          notes.push(m);
        },
        deps: makeDeps(
          new FakeAnthropic(
            turn([
              toolUse("t1", "withdraw_support_request", { reason: "δεν θέλει να τον πάρουν" }),
              toolUse("t2", "send_message", { text: "Εντάξει, το απέσυρα." }),
              toolUse("t3", "finish_wake", { decision: "send", rationale: "Το απέσυρε." }),
            ]),
          ),
        ),
      },
    );

    expect(db.store.supportRequests).toHaveLength(1);
    expect(db.store.supportRequests[0].status).toBe("withdrawn");
    expect(db.store.supportRequests[0].withdrawnAt).toBeInstanceOf(Date);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toBe("Αποσύρθηκε το αίτημα υποστήριξης: https://notis.test/admin/conversations/sub1");
  });

  it("shows a request closed in the last 30 days, and forgets an older one", async () => {
    const userTurnWith = async (row: Row) => {
      const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
      db.store.supportRequests.push(row);
      seedClaim(db);
      const fake = new FakeAnthropic(sendTurn);
      await processItem(ITEM, {
        db,
        bird: new FakeBird(),
        alert: async () => {},
        notify: async () => {},
        deps: makeDeps(fake),
      });
      return JSON.stringify(fake.requests[0].messages);
    };

    // FIXED_NOW is 2026-03-10.
    const recent = await userTurnWith(
      openRow({ status: "closed", closedAt: new Date("2026-03-05T12:00:00.000Z") }),
    );
    expect(recent).toContain(
      "CLOSED on Πέμπτη 05/03/2026, πριν 5 ημέρες (contact, filed Κυριακή 01/03/2026, πριν 9 ημέρες)",
    );

    const old = await userTurnWith(
      openRow({
        status: "withdrawn",
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
        withdrawnAt: new Date("2026-01-03T00:00:00.000Z"),
      }),
    );
    expect(old).not.toContain("WITHDRAWN");
    expect(old).toContain("<support_request>\\n(none)\\n</support_request>");
  });

  it("a wake that touches no request writes no row and sends no line", async () => {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const notes: string[] = [];

    await processItem(ITEM, {
      db,
      bird: new FakeBird(),
      alert: async () => {},
      notify: async (m) => {
        notes.push(m);
      },
      deps: makeDeps(new FakeAnthropic(sendTurn)),
    });

    expect(db.store.supportRequests).toHaveLength(0);
    expect(notes).toEqual([]);
  });
});

describe("a scheduled instant that the model wrote", () => {
  /** processItem for one reactive wake that schedules a note at `at`, with
   *  every alert and console line that the wake wrote. */
  async function scheduleAt(at: string) {
    const db = makeFakeDb({ subscriptions: [{ ...SUB }] });
    seedClaim(db);
    const anthropic = new FakeAnthropic([
      {
        content: [
          toolUse("t1", "send_message", { text: "Η απάντηση." }),
          toolUse("t2", "schedule_wakeup", { at, reason: "Να δω ξανά." }),
          toolUse("t3", "finish_wake", { rationale: "Απάντησα." }),
        ],
        stop_reason: "tool_use",
      },
    ]);
    const alerts: string[] = [];
    const consoleLines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map(String).join(" "));
      }),
    );
    try {
      await processItem(ITEM, {
        db,
        bird: new FakeBird(),
        deps: makeDeps(anthropic),
        alert: async (m) => {
          alerts.push(m);
        },
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return { db, alerts, consoleLines };
  }

  it("drops an instant that is not a time, and the alert gives its length only", async () => {
    const { db, alerts, consoleLines } = await scheduleAt("+30 690 000 0001");

    expect(db.store.scheduled).toHaveLength(0);
    expect(alerts).toEqual([
      "wake for sub1 scheduled an unparseable instant (16 characters) — note dropped",
    ]);
    expect(alerts.filter((m) => m.includes("690"))).toEqual([]);
    expect(consoleLines.filter((line) => line.includes("690"))).toEqual([]);
  });

  it("schedules the note at a valid instant, with no alert", async () => {
    const { db, alerts } = await scheduleAt("2026-11-24T09:00:00+02:00");

    expect(alerts).toEqual([]);
    expect(db.store.scheduled).toHaveLength(1);
    expect(db.store.scheduled[0]).toMatchObject({
      subscriptionId: "sub1",
      runAfter: new Date("2026-11-24T07:00:00.000Z"),
      reason: "Να δω ξανά.",
      origin: "reply",
    });
  });
});
