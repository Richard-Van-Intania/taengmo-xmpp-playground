import type { ConversationMessage } from "./conversation";
import { NS } from "./namespaces";

export interface SendRetractionOptions {
  to: string;
  messageId: string;
}

export interface MessageRetraction {
  targetId: string;
  eventId: string;
  from: string;
  timestamp: Date;
}

export interface RetractionTombstone {
  eventId: string | null;
  stamp: string | null;
}

export type RetractionState = Map<string, MessageRetraction>;

export function getRetractionKey(from: string, messageId: string): string {
  return JSON.stringify([from.split("/")[0], messageId]);
}

export function sendRetraction(socket: WebSocket, options: SendRetractionOptions): string {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not open");
  }

  if (!options.to || !options.messageId) {
    throw new Error("Invalid retraction target");
  }

  const id = crypto.randomUUID();

  const doc = document.implementation.createDocument(NS.CLIENT, "message");

  const message = doc.documentElement;

  message.setAttribute("to", options.to);
  message.setAttribute("type", "chat");
  message.setAttribute("id", id);

  const retract = doc.createElementNS(NS.RETRACT, "retract");

  retract.setAttribute("id", options.messageId);

  message.appendChild(retract);

  const fallback = doc.createElementNS(NS.FALLBACK, "fallback");

  fallback.setAttribute("for", NS.RETRACT);

  message.appendChild(fallback);

  const body = doc.createElementNS(NS.CLIENT, "body");

  body.textContent = "A previous message was retracted.";

  message.appendChild(body);

  const originId = doc.createElementNS(NS.SID, "origin-id");

  originId.setAttribute("id", id);

  message.appendChild(originId);

  const store = doc.createElementNS(NS.HINTS, "store");

  message.appendChild(store);

  const xml = new XMLSerializer().serializeToString(message);

  socket.send(xml);

  return id;
}

export function parseRetraction(root: Element): string | null {
  const retract = Array.from(root.children).find((child) => child.namespaceURI === NS.RETRACT && child.localName === "retract");

  return retract?.getAttribute("id") || null;
}

export function parseRetractionTombstone(root: Element): RetractionTombstone | null {
  const retracted = Array.from(root.children).find((child) => child.namespaceURI === NS.RETRACT && child.localName === "retracted");

  if (!retracted) return null;

  return {
    eventId: retracted.getAttribute("id"),
    stamp: retracted.getAttribute("stamp"),
  };
}

export function applyRetraction(previous: RetractionState, retraction: MessageRetraction): RetractionState {
  const key = getRetractionKey(retraction.from, retraction.targetId);

  if (previous.has(key)) {
    return previous;
  }

  const next = new Map(previous);

  next.set(key, retraction);

  return next;
}

export function applyRetractionsToMessages(messages: ConversationMessage[], retractions: RetractionState, myJid: string, recipient: string): ConversationMessage[] {
  const myBareJid = myJid.split("/")[0];
  const peer = recipient.split("/")[0];

  const matched = new Set<string>();

  const result = messages.map((message) => {
    if (!message.protocolId) {
      return message;
    }

    const key = getRetractionKey(message.from, message.protocolId);

    const retraction = retractions.get(key);

    if (!retraction) {
      return message;
    }

    matched.add(key);

    return {
      ...message,
      body: "",
      reply: null,
      markable: false,
      retractedAt: retraction.timestamp,
    };
  });

  // Create placeholders for missing original messages.
  for (const [key, retraction] of retractions) {
    if (matched.has(key)) continue;

    const sender = retraction.from.split("/")[0];

    if (sender !== myBareJid && sender !== peer) {
      continue;
    }

    const isMine = sender === myBareJid;

    const placeholder: ConversationMessage = {
      id: `retracted-${key}`,

      protocolId: retraction.targetId,

      archiveId: null,
      originId: null,

      from: sender,
      to: isMine ? peer : myBareJid,

      body: "",

      timestamp: retraction.timestamp,

      isMine,

      deliveryStatus: null,

      markable: false,

      reply: null,
      replyTargetId: retraction.targetId,

      noStore: false,

      editedAt: null,
      lastCorrectionId: null,

      retractedAt: retraction.timestamp,
    };

    result.push(placeholder);
  }

  return result.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
}
