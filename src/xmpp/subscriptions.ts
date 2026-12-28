export type SubscriptionAction = "subscribe" | "subscribed" | "unsubscribe" | "unsubscribed";
interface Device {
  label: string;
  status: string;
  priority: number;
}
export interface PresenceState {
  requests: Set<string>;
  resources: Map<string, Map<string, Device>>;
  error: string;
}
export function emptyPresence(): PresenceState {
  return { requests: new Set(), resources: new Map(), error: "" };
}
const ns = "jabber:client";
function bare(jid: string) {
  return jid.split("/")[0];
}
export function sendSubscription(socket: WebSocket, to: string, type: SubscriptionAction) {
  if (!to || to !== bare(to) || /\s/.test(to)) throw Error("Expected a bare contact JID");
  const el = document.createElementNS(ns, "presence");
  el.setAttribute("to", to);
  el.setAttribute("type", type);
  socket.send(new XMLSerializer().serializeToString(el));
}

export function receivePresence(state: PresenceState, el: Element, own: string): PresenceState {
  const from = el.getAttribute("from");
  if (el.localName !== "presence" || el.namespaceURI !== ns || !from) return state;
  const peer = bare(from);
  if (!peer || peer === bare(own)) return state;
  const type = el.getAttribute("type") ?? "available";
  if (type === "error") return { ...state, error: `Presence error from ${peer}` };
  if (type === "subscribe" || type === "unsubscribe") {
    const requests = new Set(state.requests);
    if (type === "subscribe") requests.add(peer);
    else requests.delete(peer);
    return { ...state, requests, error: "" };
  }
  if (type !== "available" && type !== "unavailable" && type !== "unsubscribed") return state;
  const resources = new Map(state.resources);
  const devices = new Map(resources.get(peer));
  if (type === "available") {
    const field = (name: string) => Array.from(el.children).find((c) => c.namespaceURI === ns && c.localName === name)?.textContent ?? "";
    const show = field("show");
    const label = show === "dnd" ? "Busy" : show === "away" ? "Away" : show === "xa" ? "Extended away" : show === "chat" ? "Free to chat" : "Online";
    devices.set(from, {
      label,
      status: field("status"),
      priority: Number(field("priority")) || 0,
    });
  } else if (type === "unsubscribed" || from === peer) devices.clear();
  else devices.delete(from);
  if (devices.size) resources.set(peer, devices);
  else resources.delete(peer);
  return { ...state, resources };
}
export function answered(state: PresenceState, peer: string) {
  const requests = new Set(state.requests);
  requests.delete(peer);
  return { ...state, requests, error: "" };
}
type Contact = { jid: string; subscription: string };
export function receives(c: Contact) {
  return c.subscription === "to" || c.subscription === "both";
}
export function shares(c: Contact) {
  return c.subscription === "from" || c.subscription === "both";
}
export function reconcilePresence(state: PresenceState, contacts: Contact[]) {
  const requests = new Set(state.requests);
  const resources = new Map(state.resources);
  for (const c of contacts) if (shares(c)) requests.delete(c.jid);
  const allowed = new Set(contacts.filter(receives).map((c) => c.jid));
  for (const peer of resources.keys()) if (!allowed.has(peer)) resources.delete(peer);
  return { ...state, requests, resources };
}
