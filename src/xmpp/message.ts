import { appendCorrection, parseCorrection } from "./correction";
import { isMarkable } from "./markers";
import { NS } from "./namespaces";
import { type MessageReaction, parseReactions } from "./reactions";
import { appendReply, createReplyFallback, type MessageReply, parseReply, type ReplyTarget } from "./reply";
import { parseRetraction, parseRetractionTombstone, type RetractionTombstone } from "./retraction";

export type MessageType = "chat" | "groupchat" | "normal" | "headline" | "error";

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
  reply: MessageReply | null;
  reaction: MessageReaction | null;
  noStore: boolean;
  replaceId: string | null;
  delayStamp: string | null;
  retractId: string | null;
  tombstone: RetractionTombstone | null;
}

export interface SendMessageOptions {
  to: string;
  body: string;
  type?: MessageType;
  reply?: ReplyTarget;
  replaceId?: string;
  noStore?: boolean;
  attachmentUrl?: string;
}

export function sendMessage(socket: WebSocket, options: SendMessageOptions): string {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const id = crypto.randomUUID();

  const type = options.type ?? "chat";

  const message = document.createElementNS(NS.CLIENT, "message");

  message.setAttribute("to", options.to);
  message.setAttribute("type", type);
  message.setAttribute("id", id);

  // XEP-0461 and XEP-0428

  const fallbackText = options.reply ? createReplyFallback(options.reply) : "";

  const body = document.createElementNS(NS.CLIENT, "body");

  body.textContent = fallbackText + options.body;

  message.appendChild(body);

  if (type === "chat") {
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

  if (options.reply) {
    appendReply(message, options.reply, fallbackText);
  }

  // XEP-0308 — Last Message Correction

  if (options.replaceId) {
    appendCorrection(message, options.replaceId);
  }

  // Preserve no-store behavior when applicable.

  if (options.noStore) {
    const hint = document.createElementNS(NS.HINTS, "no-store");

    message.appendChild(hint);
  }

  // XEP-0066 — Out of Band Data

  if (options.attachmentUrl) {
    const attachment = document.createElementNS(NS.OOB, "x");

    const url = document.createElementNS(NS.OOB, "url");

    url.textContent = options.attachmentUrl;

    attachment.appendChild(url);

    message.appendChild(attachment);
  }

  // XEP-0359 — Origin ID

  const originId = document.createElementNS(NS.SID, "origin-id");

  originId.setAttribute("id", id);

  message.appendChild(originId);

  const xml = new XMLSerializer().serializeToString(message);

  // Playground diagnostics only. Remove before release because the XML
  // can contain private text, quoted messages and file access URLs.
  console.log("Outgoing message XML:", xml);

  socket.send(xml);

  return id;
}

export function parseMessage(root: Element): ChatMessage {
  const children = Array.from(root.children);

  const body = children.find((element) => element.localName === "body" && element.namespaceURI === NS.CLIENT);

  const originId = children.find((element) => element.localName === "origin-id" && element.namespaceURI === NS.SID);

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

  const parsedReply = parseReply(root, body?.textContent ?? null);

  const retractId = parseRetraction(root);

  const tombstone = parseRetractionTombstone(root);

  const hasRetract = children.some((child) => child.namespaceURI === NS.RETRACT && child.localName === "retract");

  return {
    id: root.getAttribute("id"),
    from: root.getAttribute("from"),
    to: root.getAttribute("to"),
    type: root.getAttribute("type") ?? "normal",
    body: hasRetract || tombstone ? null : parsedReply.body,
    originId: originId?.getAttribute("id") ?? null,
    stanzaIds,
    markable: isMarkable(root),
    reply: hasRetract || tombstone ? null : parsedReply.reply,

    reaction: parseReactions(root),

    noStore: children.some((element) => element.namespaceURI === NS.HINTS && element.localName === "no-store"),

    replaceId: hasRetract ? null : parseCorrection(root),

    delayStamp: children.find((element) => element.namespaceURI === NS.DELAY && element.localName === "delay")?.getAttribute("stamp") ?? null,
    retractId,
    tombstone,
  };
}
