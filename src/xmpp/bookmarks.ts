import type { IQManager } from "./iq";
import { NS } from "./namespaces";

const node = "urn:xmpp:bookmarks:1";
const eventNS = `${NS.PUBSUB}#event`;
export type Bookmark = { room: string; name: string; nick: string; autojoin: boolean };
type State = { items: Bookmark[]; loading: boolean; saving: boolean; ready: boolean; error: string };
function el(ns: string, name: string, attrs: Record<string, string> = {}) {
  const e = document.createElementNS(ns, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}
function kids(e: Element | undefined, ns: string, name: string) {
  return Array.from(e?.children ?? []).filter((c) => c.namespaceURI === ns && c.localName === name);
}
function payload(action: string, room?: string) {
  const root = el(NS.PUBSUB, "pubsub");
  const op = el(NS.PUBSUB, action, { node });
  root.appendChild(op);
  if (action === "retract") op.setAttribute("notify", "true");
  const item = el(NS.PUBSUB, "item", { id: room ?? "" });
  if (room) op.appendChild(item);
  return { root, item };
}
function publish(b: Bookmark, original?: Element) {
  const { root, item } = payload("publish", b.room);
  // Keep extension data created by other clients.
  const conf = original ? document.importNode(original, true) : el(node, "conference");
  conf.setAttribute("autojoin", String(b.autojoin));
  if (b.name) conf.setAttribute("name", b.name);
  else conf.removeAttribute("name");
  for (const old of kids(conf, node, "nick")) conf.removeChild(old);
  if (b.nick) {
    const nick = el(node, "nick");
    nick.textContent = b.nick;
    conf.insertBefore(nick, conf.firstChild);
  }
  item.appendChild(conf);
  const options = el(NS.PUBSUB, "publish-options");
  const x = el(NS.DATA_FORMS, "x", { type: "submit" });
  for (const [key, value] of Object.entries({ FORM_TYPE: `${NS.PUBSUB}#publish-options`, "pubsub#persist_items": "true", "pubsub#max_items": "max", "pubsub#send_last_published_item": "never", "pubsub#access_model": "whitelist" })) {
    const field = el(NS.DATA_FORMS, "field", { var: key });
    if (key === "FORM_TYPE") field.setAttribute("type", "hidden");
    const v = el(NS.DATA_FORMS, "value");
    v.textContent = value;
    field.appendChild(v);
    x.appendChild(field);
  }
  options.appendChild(x);
  root.appendChild(options);
  return root;
}
function empty(): State {
  return { items: [], loading: false, saving: false, ready: false, error: "" };
}
export class Bookmarks {
  private state = empty();
  private originals = new Map<string, Element>();
  private account = "";
  private revision = 0;
  private connection = 0;
  private listeners = new Set<() => void>();
  constructor(
    private iq: () => IQManager,
    private loaded: (items: Bookmark[]) => void,
  ) {}
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
  clear() {
    this.connection++;
    this.revision++;
    this.account = "";
    this.originals.clear();
    this.update(empty());
  }
  start(jid: string) {
    this.clear();
    this.account = jid.split("/")[0];
    void this.refresh();
  }
  handle(root: Element) {
    if (root.namespaceURI !== NS.CLIENT || root.localName !== "message" || root.getAttribute("type") === "error") return false;
    const event = kids(root, eventNS, "event")[0];
    if (!event || !Array.from(event.children).some((c) => c.namespaceURI === eventNS && c.getAttribute("node") === node && ["items", "purge", "delete"].includes(c.localName))) return false;
    if (this.account && root.getAttribute("from") === this.account) void this.refresh();
    return true;
  }
  async refresh() {
    if (!this.account) return;
    const version = ++this.revision;
    this.update({ loading: true, error: "" });
    try {
      const response = await this.iq()
        .request({ type: "get", expectedFrom: this.account, payload: payload("items").root })
        .catch((e) => {
          if (e instanceof Error && e.message === "item-not-found") return null;
          throw e;
        });
      if (version !== this.revision) return;
      const originals = new Map<string, Element>();
      const items: Bookmark[] = [];
      if (response) {
        const container = kids(kids(response, NS.PUBSUB, "pubsub")[0], NS.PUBSUB, "items").find((i) => i.getAttribute("node") === node);
        if (!container) throw Error("Invalid bookmark response");
        for (const item of kids(container, NS.PUBSUB, "item")) {
          const room = item.getAttribute("id");
          const conf = kids(item, node, "conference")[0];
          if (!room || !conf || originals.has(room) || !/^[^@/\s]+@[^@/\s]+$/.test(room)) continue;
          originals.set(room, conf);
          items.push({ room, name: conf.getAttribute("name") ?? "", nick: kids(conf, node, "nick")[0]?.textContent ?? "", autojoin: ["1", "true"].includes(conf.getAttribute("autojoin") ?? "") });
        }
      }
      items.sort((a, b) => (a.room < b.room ? -1 : a.room > b.room ? 1 : 0));
      this.originals = originals;
      this.update({ items, ready: true, loading: false });
      this.loaded(items);
    } catch (e) {
      if (version === this.revision) this.update({ loading: false, ready: false, error: e instanceof Error ? e.message : "Cannot load bookmarks" });
    }
  }
  async write(room: string, b?: Bookmark) {
    if (!this.account || !this.state.ready || this.state.saving || this.state.loading) throw Error("Refresh bookmarks first");
    if (b && (b.room !== room || b.nick.includes("/") || !b.nick.trim())) throw Error("Enter a valid nickname");
    const version = this.connection;
    this.update({ saving: true, error: "" });
    try {
      const xml = b ? publish(b, this.originals.get(room)) : payload("retract", room).root;
      await this.iq().request({ type: "set", expectedFrom: this.account, payload: xml });
      if (version === this.connection) await this.refresh();
    } finally {
      if (version === this.connection) this.update({ saving: false });
    }
  }
}
