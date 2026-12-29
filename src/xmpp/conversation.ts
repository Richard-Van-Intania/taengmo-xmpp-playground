import type { ArchivedMessage } from "./mam";
import type { ChatMessage } from "./message";
import type { MessageReply } from "./reply";

export type DeliveryStatus = "sent" | "delivered" | "read";

export interface ConversationMessage {
  id: string;
  protocolId: string | null;
  archiveId: string | null;
  originId: string | null;
  from: string;
  to: string;
  body: string;
  timestamp: Date;
  isMine: boolean;
  deliveryStatus: DeliveryStatus | null;
  markable: boolean;
  reply: MessageReply | null;
  replyTargetId: string | null;
  noStore: boolean;

  editedAt: Date | null;
  lastCorrectionId: string | null;
  retractedAt?: Date | null;
}

export function getBareJid(jid: string): string {
  return jid.split("/")[0];
}

export function normalizeMessage(message: ChatMessage | ArchivedMessage, myJid: string): ConversationMessage | null {
  if (message.retractId) {
    return null;
  }

  if (message.type !== "chat" || !message.body || !message.from || message.reaction || message.replaceId) {
    return null;
  }

  if (!message.body && !message.tombstone) {
    return null;
  }

  const myBareJid = getBareJid(myJid);
  const from = getBareJid(message.from);

  const archiveId = "archiveId" in message ? message.archiveId : (message.stanzaIds.find((item) => item.by === myBareJid)?.id ?? null);

  const timestamp = "timestamp" in message ? message.timestamp : new Date();

  return {
    id: message.id ?? message.originId ?? archiveId ?? crypto.randomUUID(),

    protocolId: message.id,
    archiveId,
    originId: message.originId,
    from,
    to: getBareJid(message.to ?? myBareJid),
    body: message.body ?? "",
    timestamp,
    isMine: from === myBareJid,
    deliveryStatus: null,

    markable: message.markable && message.id !== null,

    reply: message.reply,
    replyTargetId: message.originId ?? message.id,
    noStore: message.noStore,

    editedAt: null,
    lastCorrectionId: null,
    retractedAt: message.tombstone ? (message.tombstone.stamp ? new Date(message.tombstone.stamp) : new Date()) : null,
  };
}

// Live delivery, carbons and MAM can describe the same chat. Scope client
// ids by sender (XEP-0359). Distinct archive rows can survive a manual retry.
export function mergeMessages(previous: ConversationMessage[], incoming: ConversationMessage[]): ConversationMessage[] {
  const messages = [...previous];

  const archiveIndex = new Map<string, number>();
  const originIndex = new Map<string, number>();
  const messageIndex = new Map<string, number>();

  function register(message: ConversationMessage, index: number) {
    if (message.archiveId) {
      archiveIndex.set(message.archiveId, index);
    }

    if (message.originId) {
      originIndex.set(JSON.stringify([message.from, message.originId]), index);
    }

    messageIndex.set(JSON.stringify([message.from, message.id]), index);
  }

  messages.forEach(register);

  for (const message of incoming) {
    const archiveMatch = message.archiveId ? archiveIndex.get(message.archiveId) : undefined;

    const originMatch = message.originId ? originIndex.get(JSON.stringify([message.from, message.originId])) : undefined;

    const idMatch = messageIndex.get(JSON.stringify([message.from, message.id]));

    const index = archiveMatch ?? originMatch ?? idMatch;

    if (index !== undefined && !(messages[index].archiveId && message.archiveId && messages[index].archiveId !== message.archiveId)) {
      const existing = messages[index];

      messages[index] = {
        ...existing,
        archiveId: message.archiveId ?? existing.archiveId,
        originId: message.originId ?? existing.originId,
        protocolId: existing.protocolId ?? message.protocolId,
        markable: existing.markable || message.markable,
        timestamp: message.archiveId ? message.timestamp : existing.timestamp,
      };

      register(messages[index], index);
    } else {
      const newIndex = messages.push(message) - 1;

      register(message, newIndex);
    }
  }

  return messages.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
}

export function markMessageDelivered(messages: ConversationMessage[], messageId: string, senderJid: string): ConversationMessage[] {
  const sender = getBareJid(senderJid);

  return messages.map((message) => {
    if (!message.isMine || message.id !== messageId || message.to !== sender || message.deliveryStatus === "read" || message.deliveryStatus === "delivered") {
      return message;
    }

    return {
      ...message,
      deliveryStatus: "delivered",
    };
  });
}

export function markMessagesDisplayed(messages: ConversationMessage[], messageId: string, senderJid: string): ConversationMessage[] {
  const sender = getBareJid(senderJid);

  const targetIndex = messages.findIndex((message) => message.isMine && message.to === sender && message.id === messageId);

  if (targetIndex === -1) {
    return messages;
  }

  if (messages[targetIndex].deliveryStatus === "read") {
    return messages;
  }

  return messages.map((message, index) => {
    if (index > targetIndex || !message.isMine || message.to !== sender || message.deliveryStatus === null || message.deliveryStatus === "read") {
      return message;
    }

    return {
      ...message,
      deliveryStatus: "read",
    };
  });
}
