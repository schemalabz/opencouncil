const mockEnv: { NOTIS_ALERT_WEBHOOK_URL?: string; NOTIS_ALERT_WEBHOOK_URL_TODO?: string } = {};
jest.mock("@/env.mjs", () => ({ env: mockEnv }));

import { alert, notify } from "../alert";

describe("alert and notify", () => {
  const fetchMock = jest.fn();
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
    global.fetch = fetchMock;
    log = jest.spyOn(console, "log").mockImplementation(() => {});
    error = jest.spyOn(console, "error").mockImplementation(() => {});
    mockEnv.NOTIS_ALERT_WEBHOOK_URL = "https://discord.test/webhook";
    mockEnv.NOTIS_ALERT_WEBHOOK_URL_TODO = undefined;
  });

  afterEach(() => {
    log.mockRestore();
    error.mockRestore();
  });

  function postedContent(): string {
    const init = fetchMock.mock.calls[0][1] as { body: string };
    return (JSON.parse(init.body) as { content: string }).content;
  }

  it("notify posts with its own emoji, and logs the result without the message", async () => {
    await notify("todo", "support", "Νέο αίτημα.");
    expect(postedContent()).toBe("📮 notis support: Νέο αίτημα.");
    expect(log.mock.calls).toEqual([["[alert] category=todo kind=notis-support subject=- result=sent"]]);
    expect(error).not.toHaveBeenCalled();
  });

  it("a refused alert leaves a line with the status", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 429 }));
    await alert("infra", "queue", "Κάτι χάλασε.");
    expect(error.mock.calls).toEqual([
      ["[notis:queue] Κάτι χάλασε."],
      ["[alert] category=infra kind=notis-queue subject=- result=refused status=429"],
    ]);
  });

  it("lets no mention in the message ping the channel", async () => {
    await notify("todo", "support", "@everyone γιατί;");
    const init = fetchMock.mock.calls[0][1] as { body: string };
    expect(JSON.parse(init.body).allowed_mentions).toEqual({ parse: [] });
  });

  it.each([
    ["infra", "https://discord.test/webhook"],
    ["todo", "https://discord.test/todo"],
  ] as const)("alert in %s writes the error log and posts to the webhook of the category", async (category, url) => {
    mockEnv.NOTIS_ALERT_WEBHOOK_URL_TODO = "https://discord.test/todo";
    await alert(category, "queue", "Κάτι χάλασε.");
    expect(error).toHaveBeenCalledWith("[notis:queue] Κάτι χάλασε.");
    expect(postedContent()).toBe("🚨 notis queue: Κάτι χάλασε.");
    expect(fetchMock.mock.calls.map(([to]) => to)).toEqual([url]);
  });

  it("alert posts with the emoji of the caller", async () => {
    await alert("infra", "poller", "Κάτι χάλασε.", "📡");
    expect(postedContent()).toBe("📡 notis poller: Κάτι χάλασε.");
  });

  it("never throws when the webhook fails", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    await expect(notify("todo", "support", "Νέο αίτημα.")).resolves.toBeUndefined();
    await expect(alert("todo", "queue", "Κάτι χάλασε.")).resolves.toBeUndefined();
  });

  it("sends each category to its own webhook", async () => {
    mockEnv.NOTIS_ALERT_WEBHOOK_URL_TODO = "https://discord.test/todo";
    await alert("infra", "queue", "Κάτι χάλασε.");
    await notify("todo", "support", "Νέο αίτημα.");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://discord.test/webhook",
      "https://discord.test/todo",
    ]);
  });

  it("sends a todo to the shared webhook when the category has none", async () => {
    await notify("todo", "support", "Νέο αίτημα.");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["https://discord.test/webhook"]);
  });

  it("does not compile without a category", () => {
    // Never called: tsc fails here when the category stops being required.
    const withoutCategory = [
      // @ts-expect-error news must name its category
      () => notify("support", "Νέο αίτημα."),
      // @ts-expect-error an alarm must name its category
      () => alert("queue", "Κάτι χάλασε."),
      // @ts-expect-error the emoji does not stand in for the category
      () => alert("poller", "Κάτι χάλασε.", "📡"),
    ];
    expect(withoutCategory).toHaveLength(3);
  });

  it("posts nothing without a webhook, and logs that", async () => {
    mockEnv.NOTIS_ALERT_WEBHOOK_URL = undefined;
    await notify("todo", "support", "Νέο αίτημα.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([["[alert] category=todo kind=notis-support subject=- result=no-webhook"]]);
  });
});
