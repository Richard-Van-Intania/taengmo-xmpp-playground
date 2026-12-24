import { NS } from "./namespaces";

export const CHAT_STATES = [
  "active",
  "composing",
  "paused",
  "inactive",
  "gone",
] as const;

export type ChatState = (typeof CHAT_STATES)[number];

export interface ChatStateNotification {
  from: string;
  to: string | null;
  state: ChatState;
}

export function sendChatState(
  socket: WebSocket,
  to: string,
  state: ChatState,
): void {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const message = document.createElementNS(NS.CLIENT, "message");

  message.setAttribute("to", to);
  message.setAttribute("type", "chat");

  const notification = document.createElementNS(NS.CHAT_STATES, state);

  message.appendChild(notification);

  const xml = new XMLSerializer().serializeToString(message);

  socket.send(xml);
}

export function parseChatState(root: Element): ChatStateNotification | null {
  const from = root.getAttribute("from");

  if (!from || root.getAttribute("type") !== "chat") {
    return null;
  }

  for (const element of Array.from(root.children)) {
    if (element.namespaceURI !== NS.CHAT_STATES) {
      continue;
    }

    const state = CHAT_STATES.find((value) => value === element.localName);

    if (state) {
      return {
        from,
        to: root.getAttribute("to"),
        state,
      };
    }
  }

  return null;
}
