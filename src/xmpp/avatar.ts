import type { IQManager } from "./iq";
import { NS } from "./namespaces";

const META = "urn:xmpp:avatar:metadata";
const DATA = "urn:xmpp:avatar:data";
const EVENT = `${NS.PUBSUB}#event`;
const CAPS = "http://jabber.org/protocol/caps";
const NODE = "https://github.com/Richard-Van-Intania/taengmo-xmpp-playground";
const features = [CAPS, NS.DISCO_INFO, NS.PING, NS.REPLY, NS.REACTIONS, NS.CORRECT, NS.RETRACT, "urn:xmpp:bookmarks:1+notify", `${META}+notify`].sort();
const name = "Taengmo XMPP Playground";
const maxBytes = 512 * 1024;
export type Avatar = { id: string; src: string };

function element(ns: string, tag: string, attrs: Record<string, string> = {}) {
  const el = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}
function children(parent: Element | undefined, ns: string, tag: string) {
  return Array.from(parent?.children ?? []).filter((c) => c.namespaceURI === ns && c.localName === tag);
}
function binary(bytes: Uint8Array) {
  let result = "";
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return result;
}
// XEP-0084 and XEP-0115 specify SHA-1 for these content identifiers.
async function digest(bytes: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
}
async function idFor(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(await digest(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}

export async function capabilityVersion() {
  const text = `client/web//${name}<${features.join("<")}<`;
  return btoa(binary(await digest(new TextEncoder().encode(text))));
}
export function appendCapabilities(presence: Element, ver: string) {
  presence.appendChild(element(CAPS, "c", { hash: "sha-1", node: NODE, ver }));
}

export function answerCapabilities(socket: WebSocket, iq: Element, ver: string) {
  const id = iq.getAttribute("id");
  if (iq.localName !== "iq" || iq.namespaceURI !== NS.CLIENT || iq.getAttribute("type") !== "get" || !id) return false;
  const query = children(iq, NS.DISCO_INFO, "query")[0];
  if (!query || iq.children.length !== 1) return false;
  const node = query.getAttribute("node");
  const result = element(NS.CLIENT, "iq", { type: "result", id });
  const from = iq.getAttribute("from");
  if (from) result.setAttribute("to", from);
  const info = element(NS.DISCO_INFO, "query");
  if (node !== null) info.setAttribute("node", node);
  result.appendChild(info);
  if (node !== null && node !== `${NODE}#${ver}`) {
    result.setAttribute("type", "error");
    const error = element(NS.CLIENT, "error", { type: "cancel" });
    error.appendChild(element("urn:ietf:params:xml:ns:xmpp-stanzas", "item-not-found"));
    result.appendChild(error);
  } else {
    info.appendChild(element(NS.DISCO_INFO, "identity", { category: "client", type: "web", name }));
    for (const feature of features) info.appendChild(element(NS.DISCO_INFO, "feature", { var: feature }));
  }
  socket.send(new XMLSerializer().serializeToString(result));
  return true;
}

// Only a direct PEP event triggers a refresh. Fetch the authoritative item via IQ.
export function avatarEvent(root: Element) {
  if (root.localName !== "message" || root.namespaceURI !== NS.CLIENT || root.getAttribute("type") === "error") return null;
  const event = children(root, EVENT, "event")[0];
  if (!event || !Array.from(event.children).some((c) => c.namespaceURI === EVENT && ["items", "purge", "delete"].includes(c.localName) && c.getAttribute("node") === META)) return null;
  return root.getAttribute("from")?.split("/")[0] || null;
}

async function publish(iq: IQManager, account: string, node: string, payload: Element, id?: string) {
  const pubsub = element(NS.PUBSUB, "pubsub");
  const publish = element(NS.PUBSUB, "publish", { node });
  const item = element(NS.PUBSUB, "item");
  if (id) item.setAttribute("id", id);
  item.appendChild(payload);
  publish.appendChild(item);
  pubsub.appendChild(publish);
  await iq.request({ type: "set", expectedFrom: account, payload: pubsub });
}

export async function publishAvatar(iq: IQManager, account: string, png: Blob | null): Promise<Avatar | null> {
  const metadata = element(META, "metadata");
  if (!png) {
    await publish(iq, account, META, metadata);
    return null;
  }
  if (png.type !== "image/png" || png.size > maxBytes) throw new Error("Invalid avatar PNG");
  const bytes = new Uint8Array(await png.arrayBuffer());
  const [width, height] = pngSize(bytes);
  const id = await idFor(bytes);
  const data = element(DATA, "data");
  data.textContent = btoa(binary(bytes));
  await publish(iq, account, DATA, data, id);
  metadata.appendChild(element(META, "info", { bytes: String(bytes.length), id, type: "image/png", width: String(width), height: String(height) }));
  await publish(iq, account, META, metadata, id);
  return { id, src: `data:image/png;base64,${data.textContent}` };
}

async function itemFor(iq: IQManager, peer: string, node: string, self: boolean, id?: string) {
  const payload = element(NS.PUBSUB, "pubsub");
  const request = element(NS.PUBSUB, "items", { node });
  if (id) request.appendChild(element(NS.PUBSUB, "item", { id }));
  else request.setAttribute("max_items", "1");
  payload.appendChild(request);
  const result = await iq.request({ type: "get", to: peer, expectedFrom: self ? peer : undefined, payload });
  const pubsub = children(result, NS.PUBSUB, "pubsub")[0];
  const items = children(pubsub, NS.PUBSUB, "items").find((x) => x.getAttribute("node") === node);
  return children(items, NS.PUBSUB, "item").find((x) => !id || x.getAttribute("id") === id);
}

function pngSize(bytes: Uint8Array) {
  if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n)) throw new Error("Invalid PNG");
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = [header.getUint32(16), header.getUint32(20)];
  if (size.some((n) => !n || n > 2048)) throw new Error("Invalid avatar dimensions");
  return size;
}
export async function fetchAvatar(iq: IQManager, peer: string, cached?: Avatar, self = false): Promise<Avatar | null> {
  let item: Element | undefined;
  try {
    item = await itemFor(iq, peer, META, self);
  } catch (e) {
    if (e instanceof Error && ["item-not-found", "forbidden", "not-authorized"].includes(e.message)) return null;
    throw e;
  }
  const meta = children(item, META, "metadata")[0];
  const info = children(meta, META, "info").find((x) => x.getAttribute("type") === "image/png" && !x.hasAttribute("url"));
  const id = info?.getAttribute("id");
  if (!id || !/^[a-f0-9]{40}$/i.test(id)) return null;
  if (cached?.id === id) return cached;
  const size = Number(info?.getAttribute("bytes"));
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) return null;
  const data = await itemFor(iq, peer, DATA, self, id);
  const base64 = children(data, DATA, "data")[0]?.textContent?.replace(/\s/g, "");
  if (!base64 || base64.length > 4 * Math.ceil(maxBytes / 3)) return null;
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  if (bytes.length !== size || (await idFor(bytes)) !== id.toLowerCase()) throw new Error("Avatar content mismatch");
  pngSize(bytes);
  return { id, src: `data:image/png;base64,${base64}` };
}
