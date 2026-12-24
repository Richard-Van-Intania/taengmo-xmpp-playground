import { NS } from "./namespaces";

export interface MessageReaction {
  messageId: string;
  emojis: string[];
}

export interface ReactionUpdate extends MessageReaction {
  from: string;
  eventId: string;
  timestamp: Date;
}

export type ReactionState = Map<string, Map<string, ReactionUpdate>>;

export function parseReactions(root: Element): MessageReaction | null {
  const containers = Array.from(root.children).filter(
    (element) =>
      element.namespaceURI === NS.REACTIONS &&
      element.localName === "reactions",
  );

  if (containers.length !== 1) return null;

  const reactions = containers[0];

  const messageId = reactions.getAttribute("id");

  if (!messageId) return null;

  const emojis = new Set<string>();

  for (const element of Array.from(reactions.children)) {
    if (
      element.namespaceURI !== NS.REACTIONS ||
      element.localName !== "reaction"
    ) {
      continue;
    }

    const emoji = element.textContent;

    if (emoji) {
      emojis.add(emoji);
    }
  }

  return {
    messageId,
    emojis: Array.from(emojis),
  };
}

export function sendReactions(
  socket: WebSocket,
  to: string,
  messageId: string,
  emojis: string[],
  store = true,
): string {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const id = crypto.randomUUID();

  const message = document.createElementNS(NS.CLIENT, "message");

  message.setAttribute("to", to);
  message.setAttribute("type", "chat");
  message.setAttribute("id", id);

  const reactions = document.createElementNS(NS.REACTIONS, "reactions");

  reactions.setAttribute("id", messageId);

  for (const emoji of new Set(emojis)) {
    const reaction = document.createElementNS(NS.REACTIONS, "reaction");

    reaction.textContent = emoji;

    reactions.appendChild(reaction);
  }

  message.appendChild(reactions);

  const originId = document.createElementNS(NS.SID, "origin-id");

  originId.setAttribute("id", id);

  message.appendChild(originId);

  const hint = document.createElementNS(NS.HINTS, store ? "store" : "no-store");

  message.appendChild(hint);

  const xml = new XMLSerializer().serializeToString(message);

  socket.send(xml);

  return id;
}
