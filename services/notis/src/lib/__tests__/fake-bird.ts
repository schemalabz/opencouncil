import type { TemplateName } from "../../agent/templates";
import type { BirdLike, BirdSendResult } from "../bird";
import type { BirdMessageLike } from "../bird-extract";

/**
 * The shared Bird fake: records every call per method. Without an explicit
 * result it succeeds with auto-numbered message ids (bird-1, bird-2, ...)
 * counted across all send kinds.
 */
export class FakeBird implements BirdLike {
  public sends: Array<{ conversationId: string; text: string; idempotencyKey: string }> = [];
  public templateSends: Array<{
    conversationId: string;
    phone: string;
    template: TemplateName;
    text: string;
    linkPath?: string;
    idempotencyKey: string;
  }> = [];
  public created: Array<{
    phone: string;
    name: string;
    template: TemplateName;
    text: string;
    linkPath?: string;
    idempotencyKey: string;
  }> = [];
  public smsSends: Array<{ phone: string; text: string }> = [];
  public messageReads: Array<{ conversationId: string; messageId: string }> = [];

  /** What fetchMessageBody returns. Null stands for a failed read — the
   *  caller then keeps Bird's truncated preview. */
  public messageBody: string | null = null;
  /** What fetchMessage returns: the record a failure event is repaired from. */
  public message: BirdMessageLike | null = null;

  /** Configured by default — the fake stands in for a workspace where every
   *  shell has its project id. Set false to exercise the unaddressable-
   *  template path for every shell, or name the shells that lack an id. */
  public templatesConfigured = true;
  /** The two shells of #994 start without an id, as in a workspace where
   *  Meta has not approved them yet. Clear the set to stand in for the
   *  workspace after the approval. */
  public unaddressable = new Set<TemplateName>(["notis_intro_v2", "notis_update_news"]);

  constructor(
    private result?: BirdSendResult,
    private createResult?: BirdSendResult & { conversationId?: string; alreadyExisted?: boolean },
  ) {}

  private nextResult(): BirdSendResult {
    if (this.result) return this.result;
    const n =
      this.sends.length + this.templateSends.length + this.created.length + this.smsSends.length;
    return { success: true, messageId: `bird-${n}` };
  }

  canSendTemplate(template: TemplateName): boolean {
    return this.templatesConfigured && !this.unaddressable.has(template);
  }

  async sendText(input: { conversationId: string; text: string; idempotencyKey: string }) {
    this.sends.push(input);
    return this.nextResult();
  }

  async sendTemplate(input: {
    conversationId: string;
    phone: string;
    template: TemplateName;
    text: string;
    linkPath?: string;
    idempotencyKey: string;
  }) {
    this.templateSends.push(input);
    return this.nextResult();
  }

  async createConversationWithTemplate(input: {
    phone: string;
    name: string;
    template: TemplateName;
    text: string;
    linkPath?: string;
    idempotencyKey: string;
  }) {
    this.created.push(input);
    if (this.createResult) return this.createResult;
    return { ...this.nextResult(), conversationId: `conv-new-${this.created.length}` };
  }

  async fetchMessage(input: { conversationId: string; messageId: string }) {
    this.messageReads.push(input);
    return this.message;
  }

  async fetchMessageBody(input: { conversationId: string; messageId: string }) {
    this.messageReads.push(input);
    return this.messageBody;
  }

  async sendSms(input: { phone: string; text: string }) {
    this.smsSends.push(input);
    return this.nextResult();
  }
}
