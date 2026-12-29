import { Bookmarks } from "./bookmarks";
import { discoverInfo, discoverItems } from "./discovery";
import type { IQManager } from "./iq";
import { NS } from "./namespaces";
import { type Changes, destroyQuery, ownerQuery, parseRoomSettings, type RoomSettings } from "./room-config";
import { mergeRoomLines, type RoomLine, RoomPage, roomLine } from "./room-history";

const USER = `${NS.MUC}#user`;
function el(ns: string, name: string, attrs: Record<string, string> = {}, text?: string) {
  const node = document.createElementNS(ns, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}
function child(root: Element | undefined, ns: string, name: string) {
  return root && Array.from(root.children).find((c) => c.namespaceURI === ns && c.localName === name);
}
type Member = { nick: string; role: string; affiliation: string };
const emptyHistory = { loading: false, cursor: null as string | null, historyError: "", unread: 0, loaded: false };
type Invitation = { room: string; from: string; password: string };
type State = typeof emptyHistory & {
  service: string;
  room: string;
  nick: string;
  phase: "idle" | "joining" | "confirming" | "configuring" | "joined" | "leaving";
  members: Member[];
  lines: RoomLine[];
  subject: string;
  error: string;
  invites: Invitation[];
};
export class MucSession {
  private state: State = { ...emptyHistory, service: "", room: "", nick: "", phase: "idle", members: [], lines: [], subject: "", error: "", invites: [] };
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  constructor(
    private transport: () => { socket: WebSocket; iq: IQManager },
    private blocked: (jid: string) => boolean,
  ) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  dismissInvite(room: string) {
    this.update({ invites: this.state.invites.filter((i) => i.room !== room) });
  }
  private earlyInvites: Invitation[] = [];
  private receiveInvite(invite: Invitation) {
    if (!this.state.service) {
      this.earlyInvites = [...this.earlyInvites, invite].slice(-20);
      return;
    }
    if (invite.room.endsWith(`@${this.state.service}`) && !this.blocked(invite.from.split("/")[0])) {
      this.update({ invites: [...this.state.invites.filter((i) => i.room !== invite.room), invite].slice(-20) });
    }
  }
  draft = "";
  restoreUnread(count: number) {
    if (count > 0) this.update({ unread: count });
  }
  retryStore?: Bookmarks;
  onAutojoin?: (items: { room: string; nick: string }[]) => void;
  private page?: RoomPage;
  read() {
    if (this.state.unread) this.update({ unread: 0 });
  }
  async history(older = false) {
    const { room, phase, cursor } = this.state;
    if (phase !== "joined" || this.page || (older && !cursor)) return;
    const page = new RoomPage(room);
    this.page = page;
    this.update({ loading: true, historyError: "" });
    try {
      const result = await page.query(this.transport().iq, older && cursor ? cursor : "");
      if (this.page !== page) return;
      this.page = undefined;
      this.update({ lines: mergeRoomLines(this.state.lines, result.lines), cursor: result.cursor, loading: false, loaded: true });
    } catch (e) {
      if (this.page !== page) return;
      this.page = undefined;
      this.update({ loading: false, historyError: e instanceof Error ? e.message : "Archive unavailable" });
    }
  }
  private pendingAutojoin = "";
  private rechecked = false;
  private autoAttempt = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private existingOnly = false;
  readonly bookmarks = new Bookmarks(
    () => this.transport().iq,
    () => this.tryAutojoin(),
  );
  startBookmarks(jid: string, resumed = false) {
    clearTimeout(this.retryTimer);
    this.rechecked = false;
    this.pendingAutojoin = resumed ? "" : jid.split("@")[0];
    console.info("MUC autojoin", resumed ? "Session resumed, keeping current room" : "Waiting for bookmarks and discovery");
    this.bookmarks.start(jid);
  }
  private tryAutojoin() {
    const { items, ready, saving } = this.bookmarks.snapshot();
    if (saving) this.pendingAutojoin = "";
    if (!this.pendingAutojoin || !this.state.service || !ready) return;
    const fallback = this.pendingAutojoin;
    const b = items.find((item) => item.autojoin && this.isRoom(item.room));
    if (!items.length && !this.rechecked && this.state.phase === "idle") {
      this.rechecked = true;
      console.info("MUC autojoin", "Rechecking empty bookmark list");
      this.retryTimer = setTimeout(() => {
        if (this.pendingAutojoin && !this.bookmarks.snapshot().loading) void this.bookmarks.refresh();
      }, 1200);
      return;
    }
    this.pendingAutojoin = "";
    clearTimeout(this.retryTimer);
    if (!b || this.state.phase !== "idle") {
      console.info("MUC autojoin", "Skipped", { service: this.state.service, phase: this.state.phase, count: items.length });
      return;
    }
    if (this.onAutojoin) {
      this.onAutojoin(items.filter((i) => i.autojoin && this.isRoom(i.room)).map((i) => ({ room: i.room, nick: i.nick || fallback })));
      return;
    }
    this.attemptAutojoin(b.room, b.nick || fallback, 1);
  }
  attemptAutojoin(room: string, nick: string, attempt: number) {
    try {
      this.join(room, nick, "", true);
      this.autoAttempt = attempt;
      console.info("MUC autojoin", "Presence sent", { room, attempt });
    } catch (e) {
      console.warn("MUC autojoin", "Could not send presence", e);
      this.update({ room, nick, error: e instanceof Error ? e.message : "Autojoin failed" });
    }
  }
  setService(service: string) {
    if (!this.state.service) this.update({ service });
    this.tryAutojoin();
    for (const invite of this.earlyInvites.splice(0)) this.receiveInvite(invite);
  }
  private isRoom(jid: string) {
    const [local, domain, extra] = jid.split("@");
    return !!this.state.service && !!local && !/[\s/]/.test(local) && domain === this.state.service && extra === undefined;
  }

  async listRooms() {
    if (!this.state.service) throw new Error("Room service unavailable");
    const items = await discoverItems(this.transport().iq, this.state.service);
    const rooms = new Map<string, string>();
    for (const { jid, node, name } of items) {
      if (node === null && this.isRoom(jid) && !rooms.has(jid)) rooms.set(jid, name || jid.split("@")[0]);
    }
    return Array.from(rooms, ([jid, name]) => ({ jid, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async inspectRoom(jid: string) {
    if (!this.isRoom(jid)) throw new Error("Unknown room service");
    const info = await discoverInfo(this.transport().iq, jid);
    const labels = {
      muc_public: "Public",
      muc_hidden: "Hidden",
      muc_open: "Open",
      muc_membersonly: "Members only",
      muc_passwordprotected: "Password required",
      muc_moderated: "Moderated",
      muc_unmoderated: "Unmoderated",
      muc_persistent: "Persistent",
      muc_temporary: "Temporary",
      muc_nonanonymous: "Non-anonymous",
      muc_semianonymous: "Semi-anonymous",
    };
    return {
      name: info.identities.find((i) => i.category === "conference")?.name,
      ...info.roomInfo,
      labels: Object.entries(labels)
        .filter(([key]) => info.features.has(key))
        .map(([, label]) => label),
    };
  }

  resetRoom(error = "") {
    this.page = undefined;
    this.pendingAutojoin = "";
    this.autoAttempt = 0;
    clearTimeout(this.retryTimer);
    clearTimeout(this.timer);
    this.generation++;
    this.update({ ...emptyHistory, phase: "idle", members: [], lines: [], subject: "", error });
  }
  private send(node: Element) {
    const { socket } = this.transport();
    if (socket.readyState !== WebSocket.OPEN) throw Error("Connection unavailable");
    socket.send(new XMLSerializer().serializeToString(node));
  }
  join(name: string, nickname: string, password = "", existingOnly = false) {
    const { service, phase } = this.state;
    const nick = nickname.trim();
    const normalized = name.trim().toLowerCase();
    const local = normalized.split("@")[0];
    const room = `${local}@${service}`;
    if (!service || phase !== "idle" || !/^[-\p{L}\p{M}\p{N}_.]+$/u.test(local) || (normalized !== local && normalized !== room)) {
      throw Error("Enter a room name on the discovered service");
    }
    if (!nick || nick.includes("/")) throw Error("Enter a nickname without slashes");
    const p = el(NS.CLIENT, "presence", { to: `${room}/${nick}` });
    const x = el(NS.MUC, "x");
    if (password) x.appendChild(el(NS.MUC, "password", {}, password));
    x.appendChild(el(NS.MUC, "history", { maxstanzas: "30" }));
    p.appendChild(x);
    this.send(p);
    clearTimeout(this.retryTimer);
    this.autoAttempt = 0;
    this.pendingAutojoin = "";
    this.existingOnly = existingOnly;
    if (existingOnly) console.info("MUC bookmark join", "Presence sent", room);
    this.generation++;
    this.update({ ...emptyHistory, room, nick, phase: "joining", error: "", lines: [], members: [], subject: "" });
    this.timer = setTimeout(() => {
      this.cancel("Room join timed out");
    }, 20000);
  }
  private cancel(reason: string) {
    try {
      this.send(el(NS.CLIENT, "presence", { to: `${this.state.room}/${this.state.nick}`, type: "unavailable" }));
    } catch {
      /* Transport already closed. */
    }
    this.resetRoom(reason);
  }
  leave() {
    const { room, nick, phase } = this.state;
    if (phase !== "joined") return;
    this.send(el(NS.CLIENT, "presence", { to: `${room}/${nick}`, type: "unavailable" }));
    this.update({ phase: "leaving" });
    this.timer = setTimeout(() => this.resetRoom("Leave confirmation timed out"), 10000);
  }
  private joined() {
    if (this.autoAttempt) console.info("MUC autojoin", "Joined", this.state.room);
    this.autoAttempt = 0;
    clearTimeout(this.timer);
    this.update({ phase: "joined", invites: this.state.invites.filter((i) => i.room !== this.state.room) });
  }
  confirmBookmarkCreation(accept: boolean) {
    if (this.state.phase !== "confirming") return;
    if (accept) {
      void this.configure();
      return;
    }
    const cancel = ownerQuery();
    cancel.appendChild(el(NS.DATA_FORMS, "x", { type: "cancel" }));
    try {
      void this.transport()
        .iq.request({ type: "set", to: this.state.room, payload: cancel })
        .catch(() => {});
    } finally {
      this.cancel("New room setup cancelled. Bookmark kept.");
    }
  }
  private async configure() {
    const generation = this.generation;
    this.update({ phase: "configuring" });
    const query = el(`${NS.MUC}#owner`, "query");
    query.appendChild(el(NS.DATA_FORMS, "x", { type: "submit" }));
    try {
      await this.transport().iq.request({ to: this.state.room, type: "set", payload: query });
      if (generation === this.generation) this.joined();
    } catch {
      if (generation === this.generation) this.cancel("Could not configure the new room");
    }
  }
  private currentRoom() {
    if (this.state.phase !== "joined") throw Error("Join a room first");
    return this.state.room;
  }
  private requireOwner(room: string) {
    const { members, nick } = this.state;
    if (this.currentRoom() !== room || !members.some((m) => m.nick === nick && m.affiliation === "owner")) throw Error("Room owner access required");
  }
  async loadSettings(room: string) {
    this.requireOwner(room);
    const generation = this.generation;
    const response = await this.transport().iq.request({ to: room, type: "get", payload: ownerQuery() });
    if (generation !== this.generation) throw Error("Room changed");
    this.requireOwner(room);
    return parseRoomSettings(room, response);
  }
  async saveSettings(settings: RoomSettings, changes: Changes) {
    this.requireOwner(settings.room);
    // Carry forward server options changed by another owner since the panel opened.
    const latest = await this.loadSettings(settings.room);
    this.requireOwner(settings.room);
    for (const field of settings.controls) {
      if (changes[field.key] === undefined) continue;
      if (latest.controls.find((c) => c.key === field.key)?.value !== field.value) {
        throw Error("Room settings changed. Reload before saving.");
      }
    }
    await this.transport().iq.request({ to: settings.room, type: "set", payload: latest.submit(changes) });
  }
  async destroyRoom(room: string, confirmation: string, reason: string) {
    this.requireOwner(room);
    if (confirmation !== room) throw Error("Enter the exact room JID");
    const generation = this.generation;
    await this.transport().iq.request({ to: room, type: "set", payload: destroyQuery(reason) });
    if (generation === this.generation) this.resetRoom("Room destroyed");
  }
  post(text: string) {
    if (!text.trim()) return;
    const id = crypto.randomUUID();
    const msg = el(NS.CLIENT, "message", { type: "groupchat", to: this.currentRoom(), id });
    msg.appendChild(el(NS.CLIENT, "body", {}, text));
    msg.appendChild(el(NS.SID, "origin-id", { id }));
    this.send(msg);
  }
  invite(peer: string) {
    if (!/^[^@/\s]+@[^@/\s]+$/.test(peer) || this.blocked(peer)) throw Error("Enter an unblocked contact JID");
    this.invitation(this.currentRoom(), peer, "invite");
  }
  private invitation(room: string, to: string, action: "invite" | "decline") {
    const msg = el(NS.CLIENT, "message", { to: room });
    const x = el(USER, "x");
    x.appendChild(el(USER, action, { to }));
    msg.appendChild(x);
    this.send(msg);
  }
  decline(invite: Invitation) {
    this.invitation(invite.room, invite.from, "decline");
    this.update({ invites: this.state.invites.filter((i) => i !== invite) });
  }
  async changeRole(nick: string, role: "moderator" | "participant" | "visitor" | "none") {
    const to = this.currentRoom();
    const query = el(`${NS.MUC}#admin`, "query");
    query.appendChild(el(`${NS.MUC}#admin`, "item", { nick, role }));
    await this.transport().iq.request({ type: "set", to, payload: query });
  }
  handle(root: Element): boolean {
    if (this.page?.collect(root)) return true;
    const from = root.getAttribute("from") ?? "";
    const room = from.split("/")[0],
      nick = from.slice(room.length + 1);
    const type = root.getAttribute("type");
    const presence = root.localName === "presence";
    if (root.namespaceURI !== NS.CLIENT || (!presence && root.localName !== "message")) return false;
    const x = child(root, USER, "x");
    const invite = child(x, USER, "invite")?.getAttribute("from");
    const s = this.state;
    if (!presence && invite && !nick && type !== "error") {
      this.receiveInvite({ room, from: invite, password: child(x, USER, "password")?.textContent ?? "" });
      return true;
    }
    if (!room || room !== s.room || s.phase === "idle") return type === "groupchat" || !!x;
    if (type === "error") {
      const error = child(root, NS.CLIENT, "error");
      const reason = Array.from(error?.children ?? []).find((c) => c.localName !== "text")?.localName ?? "Room request failed";
      if (presence && s.phase === "joining" && this.autoAttempt) {
        const attempt = this.autoAttempt;
        console.warn("MUC autojoin", "Rejected", { room, reason, attempt });
        this.resetRoom(`Autojoin failed (${reason})`);
        if (attempt === 1 && ["conflict", "resource-constraint", "service-unavailable"].includes(reason)) {
          this.update({ error: `Autojoin (${reason}). Retrying once…` });
          this.retryTimer = setTimeout(() => {
            const current = (this.retryStore ?? this.bookmarks).snapshot();
            if (!current.ready || !current.items.some((b) => b.room === room && b.autojoin)) {
              this.update({ error: "" });
              return;
            }
            this.attemptAutojoin(room, s.nick, 2);
          }, 2500);
        }
      } else if (presence && s.phase === "joining") this.resetRoom(reason);
      else this.update({ error: reason });
      return true;
    }
    if (presence) {
      if (this.existingOnly && s.phase === "joining" && nick === s.nick && type === "unavailable") {
        this.resetRoom("Room join ended before confirmation. Try again or check the room settings.");
        return true;
      }
      if (!x || !nick) return true;
      const codes = new Set(
        Array.from(x.children)
          .filter((c) => c.namespaceURI === USER && c.localName === "status")
          .map((c) => c.getAttribute("code")),
      );
      const self = codes.has("110");
      const item = child(x, USER, "item");
      const members = s.members.filter((m) => m.nick !== nick);
      if (type === "unavailable") {
        const renamed = codes.has("303") && item?.getAttribute("nick");
        if ((self || nick === s.nick) && !renamed) {
          this.resetRoom(child(x, USER, "destroy") ? "Room destroyed" : codes.has("322") ? "Membership required" : codes.has("307") ? "You were kicked from the room" : codes.has("301") ? "You were banned from the room" : "");
        } else this.update({ members, nick: self && renamed ? renamed : s.nick });
      } else if (!type && item) {
        members.push({ nick, role: item.getAttribute("role") ?? "", affiliation: item.getAttribute("affiliation") ?? "" });
        this.update({ members, nick: self ? nick : s.nick });
        if (self && s.phase === "joining") {
          if (this.existingOnly) console.info("MUC bookmark join", "Self presence", room, Array.from(codes));
          if (codes.has("201") && this.existingOnly) {
            // A bookmark identifies a JID, not the lifetime of the room.
            clearTimeout(this.timer);
            this.update({ phase: "confirming" });
          } else if (codes.has("201")) void this.configure();
          else this.joined();
        }
      }
      return true;
    }
    if (child(x, USER, "decline")) this.update({ error: "Invitation declined" });
    if (type !== "groupchat") return true;
    const subject = child(root, NS.CLIENT, "subject");
    if (subject) this.update({ subject: subject.textContent ?? "" });
    const line = roomLine(root, room);
    if (line) {
      const lines = mergeRoomLines(s.lines, [line]);
      const unread = s.unread + Number(lines.length > s.lines.length && !line.delayed && !!nick && nick !== s.nick);
      this.update({ lines, unread });
    }
    return true;
  }
}
