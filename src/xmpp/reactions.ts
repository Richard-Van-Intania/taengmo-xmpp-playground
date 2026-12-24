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

export function applyReaction(
  previous: ReactionState,
  update: ReactionUpdate,
): ReactionState {
  const sender = update.from.split("/")[0];

  const existing = previous.get(update.messageId)?.get(sender);

  if (existing?.eventId === update.eventId) {
    return previous;
  }

  // Ignore older updates arriving through history.
  if (existing && existing.timestamp.getTime() > update.timestamp.getTime()) {
    return previous;
  }

  const next = new Map(previous);

  const users = new Map(previous.get(update.messageId) ?? []);

  users.set(sender, {
    ...update,
    from: sender,
    emojis: [...new Set(update.emojis)],
  });

  next.set(update.messageId, users);

  return next;
}

export function getUserReactions(
  reactions: ReactionState,
  messageId: string,
  jid: string,
): string[] {
  const bareJid = jid.split("/")[0];

  return reactions.get(messageId)?.get(bareJid)?.emojis ?? [];
}

export function toggleEmoji(emojis: string[], emoji: string): string[] {
  if (emojis.includes(emoji)) {
    return emojis.filter((value) => value !== emoji);
  }

  return [...emojis, emoji];
}

export function countReactions(
  users?: Map<string, ReactionUpdate>,
): Map<string, number> {
  const counts = new Map<string, number>();

  if (!users) return counts;

  for (const user of users.values()) {
    for (const emoji of user.emojis) {
      counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
    }
  }

  return counts;
}
