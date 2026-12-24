import { NS } from "./namespaces";

export interface DisplayedMarker {
  id: string;
  from: string;
  to: string | null;
}

export function isMarkable(root: Element): boolean {
  return Array.from(root.children).some(
    (element) =>
      element.namespaceURI === NS.MARKERS && element.localName === "markable",
  );
}

export function parseDisplayedMarker(root: Element): DisplayedMarker | null {
  const from = root.getAttribute("from");

  if (!from || root.getAttribute("type") === "error") {
    return null;
  }

  const displayed = Array.from(root.children).find(
    (element) =>
      element.namespaceURI === NS.MARKERS && element.localName === "displayed",
  );

  const id = displayed?.getAttribute("id");

  if (!id) return null;

  return {
    id,
    from,
    to: root.getAttribute("to"),
  };
}

export function sendDisplayedMarker(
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

  const displayed = document.createElementNS(NS.MARKERS, "displayed");

  displayed.setAttribute("id", messageId);

  message.appendChild(displayed);

  socket.send(new XMLSerializer().serializeToString(message));
}
