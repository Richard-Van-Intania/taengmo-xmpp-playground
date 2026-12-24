import { NS } from "./namespaces";

export interface DeliveryReceipt {
  id: string;
  from: string;
  to: string | null;
}

export function requestsReceipt(root: Element): boolean {
  return Array.from(root.children).some(
    (element) =>
      element.namespaceURI === NS.RECEIPTS && element.localName === "request",
  );
}

export function parseReceipt(root: Element): DeliveryReceipt | null {
  const from = root.getAttribute("from");

  if (!from || root.getAttribute("type") === "error") {
    return null;
  }

  const received = Array.from(root.children).find(
    (element) =>
      element.namespaceURI === NS.RECEIPTS && element.localName === "received",
  );

  const id = received?.getAttribute("id");

  if (!id) return null;

  return {
    id,
    from,
    to: root.getAttribute("to"),
  };
}

export function sendReceipt(
  socket: WebSocket,
  to: string,
  messageId: string,
): void {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const message = document.createElementNS(NS.CLIENT, "message");

  message.setAttribute("to", to);
  message.setAttribute("type", "chat");
  message.setAttribute("id", crypto.randomUUID());

  const received = document.createElementNS(NS.RECEIPTS, "received");

  received.setAttribute("id", messageId);

  message.appendChild(received);

  const xml = new XMLSerializer().serializeToString(message);

  socket.send(xml);
}
