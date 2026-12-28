import { appendCapabilities } from "./avatar";
import { NS } from "./namespaces";

export type PresenceShow = "away" | "chat" | "dnd" | "xa";

export interface Presence {
  from: string | null;
  to: string | null;
  type: string;
  show: string | null;
  status: string | null;
  priority: number;
}

export interface PresenceOptions {
  show?: PresenceShow;
  status?: string;
  priority?: number;
}

export function sendPresence(socket: WebSocket, options: PresenceOptions = {}, capsVersion?: string): void {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const presence = document.createElementNS(NS.CLIENT, "presence");

  if (options.show) {
    const show = document.createElementNS(NS.CLIENT, "show");
    show.textContent = options.show;
    presence.appendChild(show);
  }

  if (options.status !== undefined) {
    const status = document.createElementNS(NS.CLIENT, "status");
    status.textContent = options.status;
    presence.appendChild(status);
  }

  if (options.priority !== undefined) {
    if (!Number.isInteger(options.priority) || options.priority < -128 || options.priority > 127) {
      throw new Error("Priority must be between -128 and 127");
    }

    const priority = document.createElementNS(NS.CLIENT, "priority");
    priority.textContent = String(options.priority);
    presence.appendChild(priority);
  }

  if (capsVersion) appendCapabilities(presence, capsVersion);
  socket.send(new XMLSerializer().serializeToString(presence));
}

export function sendUnavailablePresence(socket: WebSocket): void {
  if (socket.readyState !== WebSocket.OPEN) return;

  socket.send(`<presence xmlns="${NS.CLIENT}" type="unavailable"/>`);
}

export function parsePresence(root: Element): Presence {
  const getText = (name: string): string | null => {
    return Array.from(root.children).find((element) => element.localName === name && element.namespaceURI === NS.CLIENT)?.textContent ?? null;
  };

  return {
    from: root.getAttribute("from"),
    to: root.getAttribute("to"),
    type: root.getAttribute("type") ?? "available",
    show: getText("show"),
    status: getText("status"),
    priority: Number(getText("priority") ?? 0),
  };
}
