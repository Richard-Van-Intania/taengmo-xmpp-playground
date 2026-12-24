import type { ConversationMessage } from "./conversation";
import { NS } from "./namespaces";

export interface MessageCorrection {
  targetId: string;
  eventId: string;
  from: string;
  body: string;
  timestamp: Date;
}

export type CorrectionState = Map<string, MessageCorrection>;

export function getCorrectionKey(from: string, targetId: string): string {
  return JSON.stringify([from.split("/")[0], targetId]);
}

export function parseCorrection(root: Element): string | null {
  const replacements = Array.from(root.children).filter(
    (element) =>
      element.namespaceURI === NS.CORRECT && element.localName === "replace",
  );

  if (replacements.length !== 1) {
    return null;
  }

  return replacements[0].getAttribute("id") || null;
}

export function appendCorrection(message: Element, targetId: string): void {
  const replace = document.createElementNS(NS.CORRECT, "replace");

  replace.setAttribute("id", targetId);

  message.appendChild(replace);
}

export function applyCorrection(
  previous: CorrectionState,
  correction: MessageCorrection,
): CorrectionState {
  const key = getCorrectionKey(correction.from, correction.targetId);

  const existing = previous.get(key);

  if (existing?.eventId === correction.eventId) {
    return previous;
  }

  if (
    existing &&
    existing.timestamp.getTime() > correction.timestamp.getTime()
  ) {
    return previous;
  }

  const next = new Map(previous);

  next.set(key, {
    ...correction,
    from: correction.from.split("/")[0],
  });

  return next;
}

export function applyCorrectionsToMessages(
  messages: ConversationMessage[],
  corrections: CorrectionState,
): ConversationMessage[] {
  return messages.map((message) => {
    if (!message.protocolId) return message;

    const key = getCorrectionKey(message.from, message.protocolId);

    const correction = corrections.get(key);

    if (!correction) {
      return message;
    }

    return {
      ...message,
      body: correction.body,
      editedAt: correction.timestamp,
      lastCorrectionId: correction.eventId,
    };
  });
}
