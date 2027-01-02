import { TemplateName, currentTemplate, isWindowOpen, templateForEvent } from "./templates";
import { WakeEvent } from "./types";

/**
 * WhatsApp delivery rails: inside the 24h customer-service window (opened by
 * the reader's last message) sends go free-form; outside it every message
 * must ride an approved template shell. One implementation, shared by the
 * playground simulator and the real send path — the two must never disagree.
 *
 * Takes the wake's PRIMARY event (primaryEvent() for a coalesced wake): the
 * meatiest content decides the shell, and user_message dominating the
 * priority keeps replies free-form by construction.
 *
 * `canSend` says which shells the deployment can send. With it, a shell
 * gives its place to its successor (currentTemplate). The simulator has no
 * Bird and passes nothing, so it shows the shells of today.
 */

export type Delivery = { mode: "freeform" } | { mode: "template"; template: TemplateName };

export function decideDelivery(
  event: WakeEvent,
  lastUserMessageAt: string | undefined,
  at: Date,
  canSend: (template: TemplateName) => boolean = () => false,
): Delivery {
  // A user_message wake replies to the message that opened the window —
  // definitionally inside it.
  if (event.type === "user_message" || isWindowOpen(lastUserMessageAt, at)) {
    return { mode: "freeform" };
  }
  return { mode: "template", template: currentTemplate(templateForEvent(event), canSend) };
}
