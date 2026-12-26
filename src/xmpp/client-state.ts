import { NS } from "./namespaces";

export type ClientState = "active" | "inactive";

export function supportsClientState(features: Element): boolean {
  return Array.from(features.children).some((child) => child.localName === "csi" && child.namespaceURI === NS.CSI);
}

export function sendClientState(socket: WebSocket, state: ClientState): void {
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not open");
  }

  const xml = state === "active" ? `<active xmlns="${NS.CSI}"/>` : `<inactive xmlns="${NS.CSI}"/>`;

  socket.send(xml);
}
