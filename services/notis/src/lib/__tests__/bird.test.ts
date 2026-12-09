import { env } from "@/env.mjs";
import {
  FALLBACK_LINK_PATH,
  extractConflictingConversationId,
  realBird,
  templateParam,
} from "../bird";

jest.mock("@/env.mjs", () => ({
  env: {
    BIRD_API_KEY: "key",
    BIRD_WORKSPACE_ID: "ws-1",
    BIRD_WHATSAPP_CHANNEL_ID: "wa-channel",
    BIRD_SMS_CHANNEL_ID: "sms-channel",
    BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO: "proj-notis-intro",
    BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS: "proj-news",
    // demos_followup deliberately unset: the missing-id path.
  },
}));

function mockFetch(status: number, body: unknown): jest.Mock {
  const fn = jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }));
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

const ORIGINAL_FETCH = global.fetch;

afterEach(() => {
  jest.restoreAllMocks();
  // restoreAllMocks does not undo a plain assignment, and both helpers in
  // this file assign global.fetch directly — without this the stub leaks
  // into whatever runs next.
  global.fetch = ORIGINAL_FETCH;
});

describe("sendTemplate", () => {
  it("flattens whitespace a template parameter cannot carry", () => {
    // Meta 132018: «Param text cannot have new-line/tab characters or more
    // than 4 consecutive spaces». Bird answers 4xx, which is terminal, so a
    // line break the agent reached for costs the whole message.
    expect(templateParam("Δύο γραμμές.\nΚαι η δεύτερη.")).toBe("Δύο γραμμές. Και η δεύτερη.");
    expect(templateParam("στήλη\tστήλη")).toBe("στήλη στήλη");
    expect(templateParam("πέντε     κενά")).toBe("πέντε κενά");
    // U+2028 and U+2029 are what a validator is most likely to read as a
    // newline, and NBSP is what a model reaches for between a number and a
    // unit. None of them is an ASCII space, so a regex narrowed to «\n\t »
    // would pass every other case here and reopen 132018.
    expect(templateParam("α\u2028β")).toBe("α β");
    expect(templateParam("γ\u2029δ")).toBe("γ δ");
    expect(templateParam("5\u00a0€")).toBe("5 €");
    expect(templateParam("  τριγύρω  ")).toBe("τριγύρω");
    // A message that was always fine is untouched.
    expect(templateParam("Νέα από τον δήμο.")).toBe("Νέα από τον δήμο.");
  });

  it("sends a multi-line message as one line rather than losing it", async () => {
    const fetchMock = mockFetch(200, { id: "bm-nl" });

    await realBird.sendTemplate({
      conversationId: "conv-1",
      phone: "+306900000001",
      template: "demos_update_news",
      text: "Πρώτη γραμμή.\n\nΔεύτερη γραμμή.",
      linkPath: "athens/jul29_2_2026",
      idempotencyKey: "msg-nl",
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).template.parameters[0]).toEqual({
      type: "string",
      key: "demos_text",
      value: "Πρώτη γραμμή. Δεύτερη γραμμή.",
    });
  });

  it("posts the project-id template body with the demos_text parameter", async () => {
    const fetchMock = mockFetch(200, { id: "bm-1" });

    const result = await realBird.sendTemplate({
      conversationId: "conv-1",
      phone: "+306900000001",
      template: "demos_update_news",
      text: "Νέα από τον δήμο.",
      linkPath: "athens/jul29_2_2026",
      idempotencyKey: "msg-1",
    });

    expect(result).toMatchObject({ success: true, messageId: "bm-1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.bird.com/workspaces/ws-1/conversations/conv-1/messages");
    expect(init.headers["Idempotency-Key"]).toBe("msg-1");
    expect(JSON.parse(init.body)).toEqual({
      participantId: "wa-channel",
      participantType: "flow",
      recipients: [
        { type: "to", identifierKey: "phonenumber", identifierValue: "+306900000001" },
      ],
      template: {
        projectId: "proj-news",
        version: "latest",
        locale: "el",
        parameters: [
          { type: "string", key: "demos_text", value: "Νέα από τον δήμο." },
          { type: "string", key: "link_path", value: "athens/jul29_2_2026" },
        ],
      },
    });
  });

  it("fails visibly and non-retryably when the project id is missing", async () => {
    const fetchMock = mockFetch(200, {});
    const result = await realBird.sendTemplate({
      conversationId: "conv-1",
      phone: "+306900000001",
      template: "demos_followup",
      text: "x",
      idempotencyKey: "msg-2",
    });
    expect(result.success).toBe(false);
    expect(result.retryable).toBe(false);
    expect(result.error).toContain("demos_followup");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("createConversationWithTemplate", () => {
  it("sends creation with the fixed intro template (no parameters) and returns the ids", async () => {
    const fetchMock = mockFetch(200, {
      id: "conv-9",
      initialMessage: { id: "bm-9" },
    });

    const result = await realBird.createConversationWithTemplate({
      phone: "+306900000001",
      name: "Notis +306900000001",
      template: "notis_intro",
      text: "",
      idempotencyKey: "msg-3",
    });

    expect(result).toMatchObject({ success: true, conversationId: "conv-9", messageId: "bm-9" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.bird.com/workspaces/ws-1/conversations");
    const payload = JSON.parse(init.body);
    expect(payload.channelId).toBe("wa-channel");
    expect(payload.participants).toEqual([
      { type: "contact", identifierKey: "phonenumber", identifierValue: "+306900000001" },
    ]);
    expect(payload.initialMessage.template).toEqual({
      projectId: "proj-notis-intro",
      version: "latest",
      locale: "el",
      parameters: [],
    });
  });

  it("recovers the existing conversation id from a 409", async () => {
    mockFetch(409, {
      details: { conflictingResource: "0198c1e2-aaaa-bbbb-cccc-1234567890ab" },
    });

    const result = await realBird.createConversationWithTemplate({
      phone: "+306900000001",
      name: "n",
      template: "notis_intro",
      text: "",
      idempotencyKey: "msg-4",
    });

    expect(result).toMatchObject({
      success: false,
      alreadyExisted: true,
      conversationId: "0198c1e2-aaaa-bbbb-cccc-1234567890ab",
    });
  });
});

describe("sendSms", () => {
  it("posts the channels-API shape (no idempotency header)", async () => {
    const fetchMock = mockFetch(200, { id: "sms-1" });

    const result = await realBird.sendSms({ phone: "+306900000001", text: "γεια" });

    expect(result).toMatchObject({ success: true, messageId: "sms-1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.bird.com/workspaces/ws-1/channels/sms-channel/messages");
    expect(init.headers["Idempotency-Key"]).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({
      receiver: { contacts: [{ identifierValue: "+306900000001" }] },
      body: { type: "text", text: { text: "γεια" } },
    });
  });
});

describe("fetchMessageBody", () => {
  it("GETs the message and reads its text out of the nested body shape", async () => {
    const fetchMock = mockFetch(200, { id: "bm-1", body: { text: { text: "the whole message" } } });

    const body = await realBird.fetchMessageBody({
      conversationId: "conv-1",
      messageId: "bm-1",
    });

    expect(body).toBe("the whole message");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.bird.com/workspaces/ws-1/conversations/conv-1/messages/bm-1");
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe("AccessKey key");
    expect(init.body).toBeUndefined();
  });

  it("returns null on an error status, so the caller keeps the preview", async () => {
    mockFetch(404, { message: "not found" });
    expect(
      await realBird.fetchMessageBody({ conversationId: "conv-1", messageId: "bm-1" }),
    ).toBeNull();
  });

  it("returns null when the message carries no text", async () => {
    mockFetch(200, { id: "bm-1" });
    expect(
      await realBird.fetchMessageBody({ conversationId: "conv-1", messageId: "bm-1" }),
    ).toBeNull();
  });
});

describe("a Bird error body", () => {
  // Bird can repeat the request in an error body. The reason reaches the
  // console, the operator alerts and the message's failureReason, so it is
  // Bird's code and message only, with a number hidden: the rule of the SMS
  // receipt in @opencouncil/ui/lib/bird-sms.
  const ECHO = {
    code: "InvalidParameter",
    message: "invalid receiver +30 690 000 0001",
    request: { name: "Μαρία Παπαδοπούλου", text: "Τι ψηφίστηκε χθες;" },
  };
  const leaks = (value: unknown) => {
    const text = JSON.stringify(value);
    return text.replace(/\D/g, "").includes("6900000001") || text.includes("Μαρία") || text.includes("ψηφίστηκε");
  };

  it("keeps the code and the message and nothing else, in the send result and the console", async () => {
    mockFetch(400, ECHO);
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});

    const result = await realBird.sendText({ conversationId: "conv-1", text: "x", idempotencyKey: "k1" });

    expect(result).toMatchObject({
      success: false,
      status: 400,
      retryable: false,
      error: "HTTP 400: InvalidParameter — invalid receiver [number]",
    });
    expect(leaks(logged.mock.calls)).toBe(false);
  });

  it("hides a number in the detail of a 2xx rejection", async () => {
    mockFetch(200, { status: "rejected", detail: "blocked +306900000001" });

    const result = await realBird.sendText({ conversationId: "conv-1", text: "x", idempotencyKey: "k3" });

    expect(result).toEqual({ success: false, retryable: false, error: "blocked [number]" });
  });

  it("passes over an empty detail of a 2xx rejection to the title", async () => {
    mockFetch(200, { status: "failed", detail: "", title: "Template paused" });

    const result = await realBird.sendText({ conversationId: "conv-1", text: "x", idempotencyKey: "k4" });

    expect(result).toEqual({ success: false, retryable: false, error: "Template paused" });
  });

  it("keeps the code and the message and nothing else, in a conversation conflict without an id", async () => {
    mockFetch(409, ECHO);

    const result = await realBird.createConversationWithTemplate({
      phone: "+306900000001",
      name: "Notis",
      template: "notis_intro",
      text: "",
      idempotencyKey: "k2",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("InvalidParameter");
    expect(leaks(result)).toBe(false);
  });

  it("keeps the code and the message and nothing else, in the console when a message read fails", async () => {
    mockFetch(404, ECHO);
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});

    await realBird.fetchMessage({ conversationId: "conv-1", messageId: "bm-1" });

    expect(logged).toHaveBeenCalled();
    expect(leaks(logged.mock.calls)).toBe(false);
  });
});

describe("extractConflictingConversationId", () => {
  it("reads a UUID out of a details resource path", () => {
    expect(
      extractConflictingConversationId({ details: { resource: "conversations/9d0a2b1c-1111-2222-3333-444455556666" } }),
    ).toBe("9d0a2b1c-1111-2222-3333-444455556666");
  });

  it("reads a whole-value UUID from a named details key", () => {
    expect(
      extractConflictingConversationId({ details: { conversationId: "9d0a2b1c-1111-2222-3333-444455556666" } }),
    ).toBe("9d0a2b1c-1111-2222-3333-444455556666");
  });

  it("NEVER adopts a root-level id — that is a request id, not a conversation", () => {
    // Adopting one poisons the subscription: every later send targets a
    // conversation that does not exist, until the reader happens to write in.
    expect(
      extractConflictingConversationId({ id: "9d0a2b1c-1111-2222-3333-444455556666", message: "conflict" }),
    ).toBeUndefined();
    expect(
      extractConflictingConversationId({ conversationId: "9d0a2b1c-1111-2222-3333-444455556666" }),
    ).toBeUndefined();
  });

  it("does not substring-match a UUID out of free text in details", () => {
    expect(
      extractConflictingConversationId({ details: { message: 'see incident "9d0a2b1c-1111-2222-3333-444455556666" for context' } }),
    ).toBeUndefined();
  });

  it("does NOT scan the rest of the body — a trace id there must never be adopted", () => {
    // The adopted id is persisted on the subscription and every later
    // proactive send goes into it, so guessing is worse than reporting no
    // recoverable id.
    expect(
      extractConflictingConversationId({
        message: 'trace "9d0a2b1c-1111-2222-3333-444455556666" — conversation exists',
      }),
    ).toBeUndefined();
  });

  it("returns undefined when nothing looks like a UUID", () => {
    expect(extractConflictingConversationId({})).toBeUndefined();
    expect(extractConflictingConversationId(null)).toBeUndefined();
  });
});

describe("Bird's link shortening", () => {
  const mutableEnv = env as { BIRD_SHORT_LINKS?: "on" | "off" };
  afterEach(() => {
    delete mutableEnv.BIRD_SHORT_LINKS;
  });

  it("asks Bird not to shorten the template's links when BIRD_SHORT_LINKS is off, and says nothing otherwise", async () => {
    const send = async () => {
      const fetchMock = mockFetch(200, { id: "bm-1" });
      await realBird.sendTemplate({
        conversationId: "conv-1",
        phone: "+306900000001",
        template: "demos_update_news",
        text: "Νέα.",
        linkPath: "athens/x",
        idempotencyKey: "m-1",
      });
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
      return JSON.parse(init.body).template as Record<string, unknown>;
    };

    expect(await send()).not.toHaveProperty("shortLinks");
    mutableEnv.BIRD_SHORT_LINKS = "off";
    expect((await send()).shortLinks).toEqual({ enabled: false });
  });
});

describe("template parameters", () => {
  /**
   * The regression this exists for: Bird holds the three update shells with a
   * dynamic URL button, and rejects the send with a terminal 422 when
   * link_path is missing — "One or more fields provided in the request body
   * are malformed: missing value for variable 'link_path'". A 422 is not
   * retryable, so every one of those messages was simply lost.
   */
  const capture = () => {
    const calls: Array<Record<string, unknown>> = [];
    global.fetch = (async (_url: string, init: { body: string }) => {
      calls.push(JSON.parse(init.body) as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ id: "m1" }), text: async () => "" };
    }) as unknown as typeof fetch;
    return calls;
  };

  it("sends link_path for a shell whose URL button is dynamic", async () => {
    const calls = capture();
    await realBird.sendTemplate({
      conversationId: "c1",
      phone: "+306900000001",
      template: "demos_update_news",
      text: "Νέα: https://opencouncil.gr/athens/jul29_2_2026",
      linkPath: "athens/jul29_2_2026",
      idempotencyKey: "k1",
    });
    const params = (calls[0]?.template as { parameters: Array<{ key: string; value: string }> })
      ?.parameters;
    expect(params).toEqual(
      expect.arrayContaining([
        { type: "string", key: "demos_text", value: "Νέα: https://opencouncil.gr/athens/jul29_2_2026" },
        { type: "string", key: "link_path", value: "athens/jul29_2_2026" },
      ]),
    );
  });

  it("substitutes a real page rather than sending an empty link_path", async () => {
    const calls = capture();
    await realBird.sendTemplate({
      conversationId: "c1",
      phone: "+306900000001",
      template: "demos_update_news",
      text: "Χωρίς σύνδεσμο.",
      idempotencyKey: "k2",
    });
    const params = (calls[0]?.template as { parameters: Array<{ key: string; value: string }> })
      ?.parameters;
    expect(params).toContainEqual({ type: "string", key: "link_path", value: FALLBACK_LINK_PATH });
  });

  it("sends no parameters at all for a fixed shell", async () => {
    const calls = capture();
    await realBird.sendTemplate({
      conversationId: "c1",
      phone: "+306900000001",
      template: "notis_intro",
      text: "ignored",
      idempotencyKey: "k3",
    });
    expect((calls[0]?.template as { parameters: unknown[] })?.parameters).toEqual([]);
  });
});
