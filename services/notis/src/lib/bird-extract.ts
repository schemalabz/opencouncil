import { firstText, redactPhones } from "@opencouncil/ui/lib/bird-sms";
import type { MessageDirection, MessageStatus } from "../../generated/client";

/**
 * Bird webhook payload extraction, ported from the main app's
 * src/app/api/webhooks/bird/extract.ts. Pure and defensively typed: the
 * Conversations API has shifted field names between versions/events, so the
 * types union every variant observed in production. One deliberate
 * divergence: notis has a real `read` message status, so Bird's `read` maps
 * to it instead of collapsing into `delivered`.
 */

/** Bird channel is not a notis enum — SMS conversations are out of scope. */
export type MessageChannel = "whatsapp" | "sms";

/**
 * Bird's failure detail, on a terminal event (`whatsapp.failed`,
 * `whatsapp.rejected`, `sms.failed`) and on the message record: a stable
 * Bird code, a description, and the original WhatsApp or carrier code when
 * there is one.
 */
export interface BirdError {
  code?: string;
  description?: string;
  meta_error_code?: string | number;
  carrier_error_code?: string | number;
  occurred_at?: string;
}

export interface BirdMessageLike {
  id?: string;
  messageId?: string;
  conversationId?: string;
  conversation_id?: string;
  channelId?: string;
  channel?: string;
  direction?: string;
  kind?: string;
  status?: string;
  error?: BirdError;
  // Older shapes, kept for the events that still carry them.
  reason?: string;
  failure?: { description?: string };
  sender?: {
    type?: string;
    identifierValue?: string;
    phone?: string;
    contact?: {
      identifierValue?: string;
      platformAddress?: string;
    };
  };
  from?: string | { identifierValue?: string; phone?: string };
  contact?: { identifierValue?: string };
  participant?: { identifierValue?: string };
  preview?: { text?: string };
  body?: string | { text?: string | { text?: string } };
  text?: string;
  // Outbound events: sender is `type: "flow"` (us) with no phone — the
  // recipient phone lives here instead.
  recipients?: Array<{ identifierValue?: string }>;
}

export interface BirdWebhookPayload {
  id?: string;
  channelId?: string;
  error?: BirdError;
  lastMessage?: BirdMessageLike;
  message?: BirdMessageLike;
  // Outbound events fall back to this when `lastMessage.recipients` is
  // missing: the participant with `type: "contact"` is the user.
  featuredParticipants?: Array<{ type?: string; contact?: { identifierValue?: string } }>;
}

interface BirdWebhookEvent {
  event?: string;
  payload?: BirdWebhookPayload;
  data?: BirdWebhookPayload;
}

export interface ExtractedMessageFields {
  birdMessageId?: string;
  conversationId?: string;
  direction: MessageDirection;
  phone?: string;
  body: string;
  /** The body is Bird's conversation-list snippet, not the message: the
   *  event carried no full body. The snippet stops at ~140 characters, so
   *  the caller must read the message itself before it stores or answers
   *  this text. */
  bodyFromPreview: boolean;
  channel: MessageChannel;
  status: MessageStatus;
  failureReason?: string;
}

export interface UnwrappedEvent {
  payload: BirdWebhookPayload;
  message: BirdMessageLike | undefined;
  conversationId: string | undefined;
  payloadChannelId: string | undefined;
}

/** Bird channel IDs — passed in by callers instead of read from env so
 *  the extractor stays pure and trivially testable. */
export interface ChannelIds {
  sms?: string;
  whatsapp?: string;
}

/**
 * Translate Bird's message status strings into MessageStatus. Bird's
 * vocabulary observed so far: delivered / read; rejected / failed /
 * sending_failed / delivery_failed; pending / queued; sent / accepted.
 */
export function mapBirdMessageStatus(birdStatus: string | undefined): MessageStatus {
  const s = String(birdStatus ?? "").toLowerCase();
  if (s === "read") return "read";
  if (s === "delivered") return "delivered";
  if (s === "rejected" || s === "failed" || s.includes("failed")) return "failed";
  if (s === "pending" || s === "queued") return "pending";
  return "sent";
}

/** Extract plain text from Bird's variant body shape (string | nested object). */
function extractBodyText(body: BirdMessageLike["body"]): string | undefined {
  if (!body || typeof body === "string") return undefined;
  if (body.text && typeof body.text === "object" && typeof body.text.text === "string") {
    return body.text.text;
  }
  if (typeof body.text === "string") return body.text;
  return undefined;
}

export function unwrapEvent(event: unknown): UnwrappedEvent {
  const evt = (event ?? {}) as BirdWebhookEvent;
  const eventName = String(evt.event ?? "");
  const payload: BirdWebhookPayload = evt.payload ?? evt.data ?? (evt as BirdWebhookPayload);

  if (eventName === "conversation.updated" && payload.lastMessage) {
    return {
      payload,
      message: payload.lastMessage,
      conversationId: payload.id,
      payloadChannelId: payload.channelId,
    };
  }

  const message = payload.message ?? (payload as BirdMessageLike);
  return {
    payload,
    message,
    conversationId: message.conversationId ?? message.conversation_id,
    payloadChannelId: message.channelId ?? payload.channelId,
  };
}

export function extractDirection(message: BirdMessageLike | undefined): MessageDirection {
  const explicit = String(message?.direction ?? message?.kind ?? "").toLowerCase();
  if (explicit.includes("out")) return "outbound";
  if (explicit.includes("in")) return "inbound";
  const senderType = String(message?.sender?.type ?? "").toLowerCase();
  if (senderType === "contact") return "inbound";
  if (senderType) return "outbound";
  return "inbound";
}

export function extractInboundPhone(message: BirdMessageLike | undefined): string | undefined {
  const fromObj = message?.from && typeof message.from === "object" ? message.from : undefined;
  const fromStr = typeof message?.from === "string" ? message.from : undefined;

  return (
    message?.sender?.contact?.identifierValue ??
    message?.sender?.contact?.platformAddress ??
    fromObj?.identifierValue ??
    fromObj?.phone ??
    fromStr ??
    message?.sender?.identifierValue ??
    message?.contact?.identifierValue ??
    message?.sender?.phone ??
    message?.participant?.identifierValue
  );
}

export function extractOutboundPhone(
  message: BirdMessageLike | undefined,
  payload: BirdWebhookPayload,
): string | undefined {
  return (
    message?.recipients?.[0]?.identifierValue ??
    payload.featuredParticipants?.find((p) => p?.type === "contact")?.contact?.identifierValue
  );
}

export function extractPhone(
  direction: MessageDirection,
  message: BirdMessageLike | undefined,
  payload: BirdWebhookPayload,
): string | undefined {
  return direction === "outbound"
    ? extractOutboundPhone(message, payload)
    : extractInboundPhone(message);
}

/**
 * The message's own text, across every body shape Bird has used. Undefined
 * when the event carries none — which is when `preview.text` takes over in
 * extractBody. Exported because the same shapes come back from the
 * Conversations API when bird.ts reads a message directly.
 */
export function fullBodyText(message: BirdMessageLike | undefined): string | undefined {
  return (
    extractBodyText(message?.body) ??
    message?.text ??
    (typeof message?.body === "string" && message.body ? message.body : undefined)
  );
}

export function extractBody(message: BirdMessageLike | undefined): string {
  // Prefer the full message body. `preview.text` is Bird's conversation-list
  // snippet — truncated to ~140 chars — so it's only a last-resort fallback
  // for events that carry no body at all.
  return fullBodyText(message) ?? message?.preview?.text ?? "";
}

/**
 * Did extractBody fall back to the truncated snippet? True only when the
 * event carried no body of its own AND a snippet stood in — which is what
 * `conversation.updated` events deliver. The caller repairs those; an empty
 * body is not a truncation and has nothing to repair.
 */
export function bodyIsPreviewOnly(message: BirdMessageLike | undefined): boolean {
  return fullBodyText(message) === undefined && Boolean(message?.preview?.text);
}

export function extractChannel(
  payloadChannelId: string | undefined,
  message: BirdMessageLike | undefined,
  channelIds: ChannelIds,
): MessageChannel {
  if (payloadChannelId && payloadChannelId === channelIds.sms) return "sms";
  if (payloadChannelId && payloadChannelId === channelIds.whatsapp) return "whatsapp";
  if (String(message?.channel ?? "").toLowerCase().includes("sms")) return "sms";
  return "whatsapp";
}

/**
 * The one line that says why a message failed, for the row and the panel:
 * the WhatsApp or carrier code first when Bird passes one (the throttle
 * detection keys off those), then Bird's own code, then the description.
 * `error` lives on the message or, on a status event, beside it. The older
 * `reason` / `failure.description` shapes are read last. Undefined when
 * Bird said nothing.
 */
export function failureReasonOf(
  message: BirdMessageLike | undefined,
  payload?: BirdWebhookPayload,
): string | undefined {
  const reason = rawFailureReason(message, payload);
  // Stored, logged and alerted on: a carrier description can quote the number.
  return reason === undefined ? undefined : redactPhones(reason);
}

function rawFailureReason(message: BirdMessageLike | undefined, payload?: BirdWebhookPayload): string | undefined {
  const error = message?.error ?? payload?.error;
  if (error) {
    const code = firstText(error.meta_error_code, error.carrier_error_code, error.code);
    const parts = [code, firstText(error.description)].filter((part) => part !== undefined);
    if (parts.length > 0) return parts.join(": ");
  }
  return firstText(message?.reason, message?.failure?.description);
}

export function extractMessageFields(event: unknown, channelIds: ChannelIds): ExtractedMessageFields {
  const { payload, message, conversationId, payloadChannelId } = unwrapEvent(event);

  const direction = extractDirection(message);
  const phone = extractPhone(direction, message, payload);
  const body = extractBody(message);
  const channel = extractChannel(payloadChannelId, message, channelIds);

  return {
    birdMessageId: message?.id ?? message?.messageId,
    conversationId,
    direction,
    phone,
    body,
    bodyFromPreview: bodyIsPreviewOnly(message),
    channel,
    status: mapBirdMessageStatus(message?.status),
    failureReason: failureReasonOf(message, payload),
  };
}
