import { isMarkable } from "./markers";
import { NS } from "./namespaces";

export type MessageType =
  | "chat"
  | "groupchat"
  | "normal"
  | "headline"
  | "error";

export interface StanzaId {
  id: string;
  by: string;
}

export interface ChatMessage {
  id: string | null;
  from: string | null;
  to: string | null;
  type: string;
  body: string | null;
  originId: string | null;
  stanzaIds: StanzaId[];
  markable: boolean;
}

export interface SendMessageOptions {
  to: string;
  body: string;
  type?: MessageType;
}

export function sendMessage(
  socket: WebSocket,
  options: SendMessageOptions,
): string {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const id = crypto.randomUUID();

  const message = document.createElementNS(NS.CLIENT, "message");

  message.setAttribute("to", options.to);
  message.setAttribute("type", options.type ?? "chat");
  message.setAttribute("id", id);

  const body = document.createElementNS(NS.CLIENT, "body");
  body.textContent = options.body;

  const originId = document.createElementNS(NS.SID, "origin-id");
  originId.setAttribute("id", id);

  message.appendChild(body);

  if ((options.type ?? "chat") === "chat") {
    // XEP-0085 — Chat states

    const active = document.createElementNS(NS.CHAT_STATES, "active");

    message.appendChild(active);

    // XEP-0184 — Delivery receipts

    const request = document.createElementNS(NS.RECEIPTS, "request");

    message.appendChild(request);

    // XEP-0333 — Displayed markers

    const markable = document.createElementNS(NS.MARKERS, "markable");

    message.appendChild(markable);
  }

  message.appendChild(originId);

  const xml = new XMLSerializer().serializeToString(message);

  socket.send(xml);

  return id;
}

export function parseMessage(root: Element): ChatMessage {
  const children = Array.from(root.children);

  const body = children.find(
    (element) =>
      element.localName === "body" && element.namespaceURI === NS.CLIENT,
  );

  const originId = children.find(
    (element) =>
      element.localName === "origin-id" && element.namespaceURI === NS.SID,
  );

  const stanzaIds: StanzaId[] = [];

  for (const element of children) {
    if (element.localName === "stanza-id" && element.namespaceURI === NS.SID) {
      const id = element.getAttribute("id");
      const by = element.getAttribute("by");

      if (id && by) {
        stanzaIds.push({ id, by });
      }
    }
  }

  return {
    id: root.getAttribute("id"),
    from: root.getAttribute("from"),
    to: root.getAttribute("to"),
    type: root.getAttribute("type") ?? "normal",
    body: body?.textContent ?? null,
    originId: originId?.getAttribute("id") ?? null,
    stanzaIds,
    markable: isMarkable(root),
  };
}
