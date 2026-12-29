import { NS } from "./namespaces";

export function getAuthMechanisms(root: Element): string[] {
  return Array.from(root.getElementsByTagNameNS(NS.SASL, "mechanism"))
    .map((element) => element.textContent)
    .filter((value): value is string => value !== null);
}

// RFC 4616 encodes a reusable password. Require verified WSS before calling
// this helper and keep the entire SASL frame out of diagnostics.
export function authenticatePlain(socket: WebSocket, username: string, password: string): void {
  if (!socket.url.startsWith("wss://")) {
    throw new Error("Authentication requires WSS");
  }

  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("WebSocket is not connected");
  }

  const credentials = `\0${username}\0${password}`;

  const bytes = new TextEncoder().encode(credentials);
  const encoded = btoa(String.fromCharCode(...bytes));

  socket.send(`<auth xmlns="${NS.SASL}" mechanism="PLAIN">${encoded}</auth>`);
}
