import Anthropic, { AnthropicError, type ClientOptions } from "@anthropic-ai/sdk";
import { AnthropicLike, ModelRequest, ModelResponse } from "@/agent/types";
import { env } from "@/env.mjs";

const MCP_BETA = "mcp-client-2025-11-20";
/** 1h prompt-cache TTL — playground steps sit minutes apart, 5m dies between them. */
const CACHE_TTL_BETA = "extended-cache-ttl-2025-04-11";

let client: Anthropic | null = null;

/**
 * The SDK passes the request, the response or a stream chunk as the extra
 * arguments of a log call, and they can hold a reader's conversation. The
 * console gets the message only, at every level, so ANTHROPIC_LOG=debug is
 * safe too.
 */
export const messageOnlyLogger: NonNullable<ClientOptions["logger"]> = {
  error: (message: string) => console.error(`[anthropic] ${message}`),
  warn: (message: string) => console.warn(`[anthropic] ${message}`),
  info: (message: string) => console.info(`[anthropic] ${message}`),
  debug: (message: string) => console.debug(`[anthropic] ${message}`),
};

const TOOL_INPUT_PARSE_ERROR = "Unable to parse tool parameter JSON from model";
const STREAM_EVENT_PARSE_ERROR = "Unable to parse a stream event from the API as JSON";

/**
 * Two errors of the SDK quote what the model wrote: the text of a message to a
 * reader, or an update of the reader's profile.
 * - A tool input that is not valid JSON: the message quotes the whole input,
 *   and the JSON error inside it quotes a piece.
 * - A stream event that is not valid JSON: the SDK copies the message of the
 *   SyntaxError, which quotes a short event whole and the start of a long one,
 *   and keeps the SyntaxError as the cause.
 * Callers log the message, store it on the queue item and alert with it, so
 * either error becomes a new AnthropicError with a fixed message and no cause.
 * No caller branches on more of the error than its class. The stack starts here.
 */
export function withoutModelOutput(error: unknown): unknown {
  if (!(error instanceof AnthropicError)) return error;
  if (error.message.startsWith(TOOL_INPUT_PARSE_ERROR)) return new AnthropicError(`${TOOL_INPUT_PARSE_ERROR}.`);
  if (error.cause instanceof Error && error.cause.name === "SyntaxError") {
    return new AnthropicError(`${STREAM_EVENT_PARSE_ERROR}.`);
  }
  return error;
}

function getClient(): Anthropic {
  // Explicit per-call bounds: without them the SDK allows ~10 minutes per
  // request × 2 retries, so one hung turn could outlive the queue's
  // STALE_CLAIM_MS and get its claim reclaimed mid-run. 3 minutes covers
  // the slowest observed research turns with headroom.
  if (!client) {
    client = new Anthropic({
      apiKey: env.ANTHROPIC_API_KEY,
      timeout: 3 * 60_000,
      maxRetries: 1,
      logger: messageOnlyLogger,
    });
  }
  return client;
}

/** Real Deps.anthropic implementation over the beta namespace (MCP connector). */
export const realAnthropic: AnthropicLike = {
  async create(params: ModelRequest): Promise<ModelResponse> {
    // Streamed under the hood: the SDK rejects non-streaming requests whose
    // max_tokens could exceed its 10-minute heuristic (bites at 32k).
    const response = await getClient()
      .beta.messages.stream({
        betas: [MCP_BETA, CACHE_TTL_BETA],
        model: params.model,
        max_tokens: params.max_tokens,
        system: params.system,
        // The core builds request content structurally; the SDK validates at runtime.
        messages: params.messages as never,
        ...(params.tools ? { tools: params.tools as never } : {}),
        ...(params.mcp_servers ? { mcp_servers: params.mcp_servers as never } : {}),
        ...(params.output_config ? { output_config: params.output_config as never } : {}),
        // Summarized thinking makes the model's reasoning visible in traces —
        // without it the inspector's thinking pane is always empty.
        thinking: { type: "adaptive", display: "summarized" } as never,
      })
      .finalMessage()
      .catch((error: unknown) => {
        throw withoutModelOutput(error);
      });
    return {
      content: response.content as unknown[],
      stop_reason: response.stop_reason,
      usage: {
        input_tokens: response.usage.input_tokens,
        output_tokens: response.usage.output_tokens,
        cache_creation_input_tokens: response.usage.cache_creation_input_tokens,
        cache_read_input_tokens: response.usage.cache_read_input_tokens,
        cache_creation: (response.usage as { cache_creation?: ModelResponse["usage"]["cache_creation"] })
          .cache_creation ?? null,
        server_tool_use: (response.usage as {
          server_tool_use?: ModelResponse["usage"]["server_tool_use"];
        }).server_tool_use ?? null,
      },
    };
  },
};
