import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export interface PingResult {
  to: string;
  latency: number;
  timestamp: Date;
}

export async function sendPing(iq: IQManager, to: string, timeout = 10000): Promise<PingResult> {
  const ping = document.createElementNS(NS.PING, "ping");

  const startedAt = performance.now();

  await iq.request({
    type: "get",
    to,
    payload: ping,
    timeout,
  });

  const latency = performance.now() - startedAt;

  return {
    to,
    latency: Math.round(latency * 100) / 100,
    timestamp: new Date(),
  };
}

export function isPingRequest(root: Element): boolean {
  if (root.localName !== "iq" || root.namespaceURI !== NS.CLIENT || root.getAttribute("type") !== "get" || !root.getAttribute("id")) {
    return false;
  }

  const children = Array.from(root.children);

  return children.length === 1 && children[0].localName === "ping" && children[0].namespaceURI === NS.PING;
}

export function respondToPing(socket: WebSocket, request: Element, allowed: boolean): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }

  const id = request.getAttribute("id");
  const from = request.getAttribute("from");

  if (!id) return;

  const doc = document.implementation.createDocument(NS.CLIENT, "iq");

  const iq = doc.documentElement;

  iq.setAttribute("id", id);

  if (from) {
    iq.setAttribute("to", from);
  }

  if (allowed) {
    iq.setAttribute("type", "result");
  } else {
    iq.setAttribute("type", "error");

    const ping = doc.createElementNS(NS.PING, "ping");

    iq.appendChild(ping);

    const error = doc.createElementNS(NS.CLIENT, "error");

    error.setAttribute("type", "cancel");

    const unavailable = doc.createElementNS(NS.STANZAS, "service-unavailable");

    error.appendChild(unavailable);

    iq.appendChild(error);
  }

  const xml = new XMLSerializer().serializeToString(iq);

  socket.send(xml);
}
