// Which channel each default sender of Notis posts to. The other suites pass
// their own `alert` and `notify`, or raise no alarm, so only this one sees the
// category of a default sender: real alert.ts, and a fetch that sends nothing.
const mockWebhooks = {
  infra: "https://discord.test/infra",
  todo: "https://discord.test/todo",
};
jest.mock("@/env.mjs", () => ({
  env: {
    ...jest.requireActual("@/env.mjs").env,
    NOTIS_ALERT_WEBHOOK_URL: mockWebhooks.infra,
    NOTIS_ALERT_WEBHOOK_URL_TODO: mockWebhooks.todo,
    BIRD_WEBHOOK_SECRET: "test-secret",
  },
}));
jest.mock("../db", () => ({ hasNotisDb: jest.fn(), notisDb: jest.fn() }));
jest.mock("../main-db", () => ({ hasMainDb: jest.fn(), mainDb: jest.fn() }));

import { FIXED_NOW, FakeAnthropic, makeDeps, toolUse } from "../../agent/__tests__/helpers";
import { POST } from "@/app/api/webhooks/bird/route";
import { resolveInboundBody } from "@/app/api/webhooks/bird/handlers";
import { maybeCompact } from "../compaction";
import { hasNotisDb, notisDb } from "../db";
import { runJanitor } from "../janitor";
import { hasMainDb } from "../main-db";
import { resetPollerMemory, runPollerTick } from "../poller";
import { processItem } from "../queue";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signBirdWebhook } from "../webhook-signature";
import { FakeBird } from "./fake-bird";
import { type Row, makeFakeDb } from "./fake-db";

const fetchMock = jest.fn();
const realFetch = global.fetch;
const posts = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url,
    content: (JSON.parse(init.body) as { content: string }).content,
  }));

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  global.fetch = fetchMock;
  jest.mocked(hasNotisDb).mockReturnValue(false);
  jest.mocked(hasMainDb).mockReturnValue(false);
  resetPollerMemory();
  for (const level of ["log", "warn", "error"] as const) {
    jest.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = realFetch;
});

/** One wake that answers a reader, with the default senders of queue.ts. */
async function wake(call: ReturnType<typeof toolUse>, supportRequests: Row[] = []) {
  const db = makeFakeDb({
    subscriptions: [{ id: "sub1", userId: "user1", phone: "+306900000001", status: "active", birdConversationId: "conv-1" }],
  });
  db.store.queue.set("q1", { id: "q1", status: "running", attempts: 1 });
  db.store.supportRequests.push(...supportRequests);
  await processItem(
    {
      id: "q1",
      subscriptionId: "sub1",
      lane: "live",
      events: [{ type: "user_message", at: FIXED_NOW.toISOString(), text: "Γεια." }],
      attempts: 1,
    },
    {
      db,
      bird: new FakeBird(),
      deps: makeDeps(
        new FakeAnthropic([
          {
            content: [
              call,
              toolUse("t2", "send_message", { text: "Εντάξει." }),
              toolUse("t3", "finish_wake", { decision: "send", rationale: "Απάντησα." }),
            ],
            stop_reason: "tool_use",
          },
        ]),
      ),
    },
  );
}

describe("a support request goes to todo", () => {
  const file = toolUse("t1", "open_support_request", { kind: "contact", summary: "Θέλει άνθρωπο." });
  const openRequest = (): Row => ({
    id: "sr1",
    subscriptionId: "sub1",
    kind: "contact",
    status: "open",
    summary: "Θέλει άνθρωπο.",
    readerWords: "Θέλω άνθρωπο.",
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    withdrawnAt: null,
    closedAt: null,
  });

  it.each([
    { change: "opened", call: file, before: () => [], line: "Νέο αίτημα υποστήριξης" },
    { change: "updated", call: file, before: () => [openRequest()], line: "Ενημερώθηκε το αίτημα υποστήριξης" },
    {
      change: "withdrawn",
      call: toolUse("t1", "withdraw_support_request", { reason: "δεν θέλει" }),
      before: () => [openRequest()],
      line: "Αποσύρθηκε το αίτημα υποστήριξης",
    },
  ])("$change", async ({ call, before, line }) => {
    await wake(call, before());
    expect(posts()).toEqual([
      { url: mockWebhooks.todo, content: expect.stringContaining(`📮 notis support: ${line}`) },
    ]);
  });
});

describe("an alarm goes to infra", () => {
  const expectOneAlarm = (start: string) =>
    expect(posts()).toEqual([{ url: mockWebhooks.infra, content: expect.stringContaining(start) }]);

  it("queue", async () => {
    await wake(toolUse("t1", "schedule_wakeup", { at: "not a time", reason: "Να δω ξανά." }));
    expectOneAlarm("🚨 notis queue: wake for sub1 scheduled an unparseable instant");
  });

  it("poller", async () => {
    const db = makeFakeDb();
    jest.spyOn(db.notisScheduledWake, "findMany").mockRejectedValue(new Error("database down"));
    await expect(runPollerTick({ db, bird: new FakeBird() })).rejects.toThrow("database down");
    expectOneAlarm("📡 notis poller: tick failed");
  });

  it("compaction", async () => {
    const db = makeFakeDb();
    jest.spyOn(db.notisWake, "count").mockRejectedValue(new Error("database down"));
    await maybeCompact(db, { id: "sub1", status: "active", memory: null, memoryThrough: null });
    expectOneAlarm("🚨 notis compaction: compaction failed for sub1");
  });

  it("janitor", async () => {
    jest.mocked(hasNotisDb).mockReturnValue(true);
    jest.mocked(hasMainDb).mockReturnValue(true);
    jest.mocked(notisDb).mockImplementation(() => {
      throw new Error("database down");
    });
    await expect(runJanitor()).rejects.toThrow("database down");
    expectOneAlarm("🧹 notis janitor: run failed");
  });

  it("the handlers of the Bird webhook", async () => {
    await resolveInboundBody(
      { direction: "inbound", body: "Γεια", bodyFromPreview: true, channel: "whatsapp", status: "sent" },
      { db: makeFakeDb(), bird: new FakeBird() },
      "sub1",
    );
    expectOneAlarm("🚨 notis webhook: Inbound event carried only Bird's truncated preview");
  });

  it("the route of the Bird webhook, in production without a database", async () => {
    jest.replaceProperty(process.env, "NODE_ENV", "production");
    const url = "https://notis.test/api/webhooks/bird";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = "{}";
    const response = await POST(
      new Request(url, {
        method: "POST",
        body: rawBody,
        headers: {
          host: "notis.test",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signBirdWebhook({ rawBody, url, timestamp, secret: "test-secret" }),
        },
      }),
    );
    expect(response.status).toBe(503);
    expectOneAlarm("🚨 notis webhook: inbound Bird event with no NOTIS_DATABASE_URL");
  });
});
