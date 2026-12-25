import type { IQManager } from "./iq";
import { type ChatMessage, parseMessage } from "./message";
import { NS } from "./namespaces";

export type CarbonDirection = "sent" | "received";

export interface CarbonMessage {
  direction: CarbonDirection;
  message: ChatMessage;
  element: Element;
}

export async function enableCarbons(iq: IQManager, jid: string): Promise<void> {
  const enable = document.createElementNS(NS.CARBONS, "enable");

  await iq.request({
    type: "set",
    payload: enable,
    expectedFrom: jid.split("/")[0],
  });
}

export async function disableCarbons(iq: IQManager, jid: string): Promise<void> {
  const disable = document.createElementNS(NS.CARBONS, "disable");

  await iq.request({
    type: "set",
    payload: disable,
    expectedFrom: jid.split("/")[0],
  });
}

export function isCarbonMessage(root: Element): boolean {
  return Array.from(root.children).some((child) => child.namespaceURI === NS.CARBONS && (child.localName === "sent" || child.localName === "received"));
}

export function parseCarbonMessage(root: Element, myJid: string): CarbonMessage | null {
  if (root.localName !== "message" || root.namespaceURI !== NS.CLIENT) {
    return null;
  }

  const myBareJid = myJid.split("/")[0];

  // XEP-0280 security check.
  if (root.getAttribute("from") !== myBareJid) {
    console.warn("Rejected invalid carbon sender");
    return null;
  }

  const wrappers = Array.from(root.children).filter((child) => child.namespaceURI === NS.CARBONS && (child.localName === "sent" || child.localName === "received"));

  if (wrappers.length !== 1) return null;

  const wrapper = wrappers[0];

  const direction = wrapper.localName as CarbonDirection;

  const forwarded = Array.from(wrapper.children).filter((child) => child.localName === "forwarded" && child.namespaceURI === NS.FORWARD);

  if (forwarded.length !== 1) return null;

  const messages = Array.from(forwarded[0].children).filter((child) => child.localName === "message" && child.namespaceURI === NS.CLIENT);

  if (messages.length !== 1) return null;

  const inner = messages[0];

  if (isCarbonMessage(inner)) return null;

  const from = inner.getAttribute("from")?.split("/")[0];
  const to = inner.getAttribute("to")?.split("/")[0];

  if (!from || !to) return null;

  if (direction === "sent" && from !== myBareJid) {
    return null;
  }

  if (direction === "received" && to !== myBareJid) {
    return null;
  }

  const message = parseMessage(inner);

  if (!message) return null;

  return {
    direction,
    message,
    element: inner,
  };
}
