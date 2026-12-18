import { format, formatWithOptions } from "node:util";
import Anthropic, { AnthropicError } from "@anthropic-ai/sdk";
import { messageOnlyLogger, realAnthropic, withoutModelOutput } from "../anthropic";

jest.mock("@/env.mjs", () => ({ env: { ANTHROPIC_API_KEY: "key" } }));

// What the model wrote to a reader: it must not reach the console.
const TOOL_INPUT = '{"text": "Καλημέρα Μαρία, το θέμα σου ψηφίστηκε χθες';

const READER_TEXT = "Με λένε Κανάρια και μένω στην οδό Καναρινιού 77";
const MODEL_TEXT = "Καλημέρα Κανάρια, το θέμα σου ψηφίστηκε";
const CANARY = "Κανάρια";

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;
const LOGGER_LEVELS = ["error", "warn", "info", "debug"] as const;

/** Every level, and the whole of each argument: a log exporter does not stop at depth 2 as format() does. */
function captureConsole(): () => string {
  const lines: string[] = [];
  for (const method of CONSOLE_METHODS) {
    jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(formatWithOptions({ depth: Infinity }, ...args));
    });
  }
  return () => lines.join("\n");
}

const sse = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;

const MESSAGE_START = sse("message_start", {
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
});

/** A tool_use block whose input is not valid JSON: no colon after the key. */
const BROKEN_TOOL_INPUT = [
  MESSAGE_START,
  sse("content_block_start", {
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "toolu_1", name: "send_message", input: {} },
  }),
  sse("content_block_delta", {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: `{"text" "${MODEL_TEXT}"}` },
  }),
  sse("content_block_stop", { type: "content_block_stop", index: 0 }),
].join("");

/** An event whose data is not JSON at all: V8 quotes a short text in the SyntaxError. */
const NOT_JSON_EVENT = [MESSAGE_START, sse("content_block_delta", `${CANARY}, καλημέρα`)].join("");

/** An event whose data is not valid JSON: the SDK logs the data at the error level. */
const BROKEN_EVENT = [
  MESSAGE_START,
  sse("content_block_delta", `{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${MODEL_TEXT}"`),
].join("");

const REQUEST = {
  model: "m",
  max_tokens: 100,
  system: [{ type: "text" as const, text: "system" }],
  messages: [{ role: "user", content: READER_TEXT }],
};

const caught = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: unknown) => error,
  );

afterEach(() => {
  jest.restoreAllMocks();
});

describe("withoutModelOutput", () => {
  const syntaxError = (text: string) => {
    try {
      JSON.parse(text);
    } catch (error) {
      return error as SyntaxError;
    }
    throw new Error("valid JSON");
  };

  it("drops the model's tool input from the SDK's parse error, and keeps its class", () => {
    const error = new AnthropicError(
      `Unable to parse tool parameter JSON from model. Please retry your request or adjust your prompt. Error: ${syntaxError(TOOL_INPUT)}. JSON: ${TOOL_INPUT}`,
    );

    const result = withoutModelOutput(error);

    expect(result).toBeInstanceOf(AnthropicError);
    expect((result as Error).message).toBe("Unable to parse tool parameter JSON from model.");
    expect(formatWithOptions({ depth: Infinity }, result)).not.toContain("Μαρία");
  });

  it("drops the model's text from the SDK's error for a stream event that is not JSON, and its cause", () => {
    const cause = syntaxError("Γεια σου Μαρία");
    // As the SDK wraps an error of JSON.parse.
    const error = new AnthropicError(cause.message);
    error.cause = cause;
    expect(String(error)).toContain("Μαρία");

    const result = withoutModelOutput(error);

    expect(result).toBeInstanceOf(AnthropicError);
    expect((result as Error).message).toBe("Unable to parse a stream event from the API as JSON.");
    expect((result as Error).cause).toBeUndefined();
    expect(formatWithOptions({ depth: Infinity }, result)).not.toContain("Μαρία");
  });

  it("leaves any other error as it is", () => {
    const error = new AnthropicError("Connection error.");
    error.cause = new TypeError("fetch failed");
    expect(withoutModelOutput(error)).toBe(error);
    expect(error.message).toBe("Connection error.");
  });
});

describe("messageOnlyLogger", () => {
  it.each(LOGGER_LEVELS)("%s writes the SDK's message, and never the data that comes with it", (level) => {
    const logged = jest.spyOn(console, level).mockImplementation(() => {});

    messageOnlyLogger[level]("Could not parse message into JSON:", TOOL_INPUT);

    expect(logged.mock.calls).toEqual([["[anthropic] Could not parse message into JSON:"]]);
  });
});

// The real SDK, with a stub of fetch and ANTHROPIC_LOG=debug, so that the SDK
// logs every request and response.
describe("realAnthropic.create", () => {
  const originalFetch = global.fetch;
  const originalLogLevel = process.env.ANTHROPIC_LOG;
  // The client keeps the fetch that is global when it is built, on the first call.
  let stream = "";

  beforeAll(() => {
    process.env.ANTHROPIC_LOG = "debug";
    global.fetch = (async () =>
      new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })) as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
    if (originalLogLevel === undefined) delete process.env.ANTHROPIC_LOG;
    else process.env.ANTHROPIC_LOG = originalLogLevel;
  });

  it("control: the SDK's own error and logger print the model's text", async () => {
    const plainClient = () => new Anthropic({ apiKey: "key", maxRetries: 0 });

    stream = BROKEN_TOOL_INPUT;
    captureConsole();
    expect(format(await caught(plainClient().beta.messages.stream(REQUEST as never).finalMessage()))).toContain(
      MODEL_TEXT,
    );

    stream = BROKEN_EVENT;
    const output = captureConsole();
    await caught(plainClient().beta.messages.stream(REQUEST as never).finalMessage());
    expect(output()).toContain(MODEL_TEXT);
    expect(output()).toContain(READER_TEXT);
  });

  it("throws the SDK's tool input error without the input", async () => {
    stream = BROKEN_TOOL_INPUT;
    const output = captureConsole();

    const error = await caught(realAnthropic.create(REQUEST));

    expect(error).toBeInstanceOf(AnthropicError);
    expect((error as Error).message).toBe("Unable to parse tool parameter JSON from model.");
    expect(`${format(error)}\n${output()}`).not.toContain(CANARY);
  });

  it("throws the SDK's error for a stream event that is not JSON without the event", async () => {
    stream = NOT_JSON_EVENT;
    captureConsole();
    const plain = await caught(new Anthropic({ apiKey: "key", maxRetries: 0 }).beta.messages.stream(REQUEST as never).finalMessage());
    // Control: V8 quotes the event in the message of the SDK's own error.
    expect((plain as Error).message).toContain(CANARY);

    const output = captureConsole();
    const error = await caught(realAnthropic.create(REQUEST));

    expect(error).toBeInstanceOf(AnthropicError);
    expect((error as Error).message).toBe("Unable to parse a stream event from the API as JSON.");
    expect(`${formatWithOptions({ depth: Infinity }, error)}\n${output()}`).not.toContain(CANARY);
  });

  it("writes each SDK log call as one message, at every level", async () => {
    stream = BROKEN_EVENT;
    const output = captureConsole();

    const error = await caught(realAnthropic.create(REQUEST));

    expect(error).toBeInstanceOf(Error);
    // The capture is live: a debug line and an error line of the SDK are there.
    expect(output()).toMatch(/\[anthropic\] \[log_[^\]]+\] sending request/);
    expect(output()).toContain("[anthropic] Could not parse message into JSON:");
    const calls = CONSOLE_METHODS.flatMap((method) => (console[method] as jest.Mock).mock.calls);
    expect(calls.filter((args) => args.length !== 1 || !String(args[0]).startsWith("[anthropic] "))).toEqual([]);
    expect(`${format(error)}\n${output()}`).not.toContain(CANARY);
  });
});
