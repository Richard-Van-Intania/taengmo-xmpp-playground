import { Bookmarks } from "./bookmarks";
import { appendCorrection } from "./correction";
import { discoverInfo, discoverItems } from "./discovery";
import type { IQManager } from "./iq";
import { NS } from "./namespaces";
import { toggleEmoji } from "./reactions";
import { appendReply, createReplyFallback } from "./reply";
import { type Changes, destroyQuery, ownerQuery, parseRoomSettings, type RoomSettings } from "./room-config";
import { actor, mentions, mergeRoomLines, OCCUPANT, projectRoom, type RoomLine, RoomPage, roomLine } from "./room-history";
import { moderationRequest, moderationVersion } from "./room-moderation";
import { defaults, type Preference, parseVoice, RoomStorage, roomPicture, type Voice, voiceForm } from "./room-tools";
import { type UploadOptions, uploadFile } from "./upload";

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
const ADMIN = `${NS.MUC}#admin`;
export type ListKind = "owner" | "member" | "admin" | "outcast";
const changes = {
  Kick: { role: "none" },
  Mute: { role: "visitor" },
  "Give voice": { role: "participant" },
  "Make moderator": { role: "moderator" },
  "Remove moderator": { role: "participant" },
  Ban: { affiliation: "outcast" },
  "Grant membership": { affiliation: "member" },
  "Revoke membership": { affiliation: "none" },
  "Make owner": { affiliation: "owner" },
  "Make admin": { affiliation: "admin" },
  "Demote to member": { affiliation: "member" },
} as const;
export type ModerationAction = keyof typeof changes;
export function actionsFor(me: Member, target: Member): ModerationAction[] {
  if (me.role !== "moderator" || target.nick === me.nick || (me.jid && target.jid === me.jid) || target.affiliation === "owner") return [];
  const owner = me.affiliation === "owner";
  if (target.affiliation === "admin") return owner && target.jid ? ["Demote to member", "Make owner"] : [];
  const result: ModerationAction[] = [];
  if (target.role !== "moderator") result.push(target.role === "visitor" ? "Give voice" : "Mute", "Kick");
  if (owner || me.affiliation === "admin") {
    result.push(target.role === "moderator" ? "Remove moderator" : "Make moderator");
    if (target.jid) {
      result.push(target.affiliation === "member" ? "Revoke membership" : "Grant membership", "Ban");
      if (owner) result.push("Make admin", "Make owner");
    }
  }
  return result;
}
export type Member = { jid?: string; visit: string; occupant?: string; nick: string; role: string; affiliation: string };
const emptyHistory = {
  ...defaults,
  moderation: "",
  typing: [] as string[],
  moderationNotice: "",
  occupants: false,
  publicJids: false,
  mentionCount: 0,
  loading: false,
  cursor: null as string | null,
  historyError: "",
  unread: 0,
  loaded: false,
};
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
    readonly account = "",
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
  private events: RoomLine[] = [];

  onMention?: (from: string, mention: boolean) => void;
  private self() {
    const me = this.state.members.find((m) => m.nick === this.state.nick);
    return actor(me ?? { nick: this.state.nick }, this.state);
  }
  mine(line: RoomLine) {
    const me = this.state.members.find((m) => m.nick === this.state.nick);
    if (!me || !line.nick) return false;
    if (this.state.occupants && line.occupant && me.occupant) return line.occupant === me.occupant;
    return line.nick === me.nick && line.visit === me.visit;
  }
  canRetract(line: RoomLine) {
    return !!line.archiveId && this.mine(line) && ((this.state.occupants && !!line.occupant) || this.state.publicJids);
  }
  myVotes(line: RoomLine) {
    return line.votes?.get(this.self()) ?? [];
  }
  async checkIdentity() {
    const generation = this.generation;
    try {
      const { features } = await discoverInfo(this.transport().iq, this.currentRoom());
      if (generation !== this.generation) return;
      const identity = { stableIds: features.has(NS.SID), moderation: moderationVersion(features), occupants: features.has(OCCUPANT), publicJids: features.has("muc_nonanonymous") };
      this.update(identity);
      this.ingest([]);
    } catch {
      /* Remain conservative when the room does not advertise occupant IDs. */
    }
  }
  private storage = new RoomStorage("");
  private lastDisplayed = "";
  private avatarVersion = 0;
  private counts() {
    const pending = this.storage.pending;
    return { unread: pending.size, mentionCount: Array.from(pending.values()).filter(Boolean).length, storageError: this.storage.error };
  }
  preferences(preference: Preference, markers: boolean) {
    this.storage.preference = preference;
    this.storage.markers = markers;
    this.storage.save();
    this.update({ preference, markers, storageError: this.storage.error });
  }
  private ingest(events: RoomLine[], live = false, recovered?: Set<string>) {
    const s = this.state;
    const merged = mergeRoomLines(this.events, events);
    const fresh = live && merged.length > this.events.length;
    this.events = merged;
    const lines = projectRoom(merged, s);
    const db = this.storage;
    const incoming = events[0];
    let alert = false,
      mention = false;
    for (const line of lines) {
      const key = line.roomId ?? line.key;
      if (line.removed) {
        db.pending.delete(key);
        if (line.retract) db.pending.delete(line.retract);
        continue;
      }
      const recent = fresh && line.key === incoming.key && !incoming.delayed;
      const offline = !!line.archiveId && recovered?.has(line.archiveId);
      if (!(recent || offline) || !line.nick || line.nick === s.nick || this.mine(line) || db.seen.has(key) || db.pending.has(key)) continue;
      const tagged = mentions(line.body, s.nick);
      db.pending.set(key, tagged);
      if (recent) {
        alert = true;
        mention = tagged;
      }
    }
    for (const line of events) if (line.retract && line.moderation) db.pending.delete(line.retract);
    if (events.length) db.save();
    this.update({ lines, ...this.counts() });
    if (alert && (s.preference === "all" || (s.preference === "mentions" && mention))) this.onMention?.(incoming.nick, mention);
  }
  draft = "";
  retryStore?: Bookmarks;
  onAutojoin?: (items: { room: string; nick: string }[]) => void;
  private page?: RoomPage;
  read() {
    if (this.page && !this.state.loaded) return;
    const s = this.state;
    if (!s.unread) return;
    const target = [...s.lines].reverse().find((l) => l.nick && l.nick !== s.nick && !l.removed && !this.mine(l) && l.roomId && this.storage.pending.has(l.roomId));
    for (const id of this.storage.pending.keys()) this.storage.seen.add(id);
    this.storage.pending.clear();
    this.storage.save();
    this.update(this.counts());
    if (s.markers && s.stableIds && target?.roomId && target.roomId !== this.lastDisplayed && s.members.some((m) => m.nick === s.nick && m.role !== "visitor")) {
      try {
        const msg = this.message();
        msg.appendChild(el(NS.MARKERS, "displayed", { id: target.roomId }));
        msg.appendChild(el(NS.HINTS, "no-store"));
        this.send(msg);
        this.lastDisplayed = target.roomId;
      } catch {
        /* Read state is local even when a marker cannot be sent. */
      }
    }
  }
  async history(older = false) {
    const { room, phase, cursor } = this.state;
    if (phase !== "joined" || this.page || (older && !cursor)) return;
    const generation = this.generation;
    const db = this.storage;
    const baseline = older ? null : db.cursor;
    let before = older && cursor ? cursor : "";
    const events: RoomLine[] = [];
    const recovered = new Set<string>();
    let newest: string | undefined;
    let latest = 0;
    const visited = new Set<string>();
    this.update({ loading: true, historyError: "" });
    try {
      while (true) {
        if (visited.has(before)) throw Error("Room archive cursor repeated");
        visited.add(before);
        const page = new RoomPage(room);
        this.page = page;
        const result = await page.query(this.transport().iq, before);
        if (generation !== this.generation || this.page !== page) return;
        latest = Math.max(latest, result.latest);
        newest ??= result.ids.at(-1);
        events.unshift(...result.lines);
        const index = baseline ? result.ids.indexOf(baseline) : -1;
        if (baseline !== null) {
          for (const id of result.ids.slice(index + 1)) recovered.add(id);
        }
        if (baseline === null || index >= 0 || !result.cursor || !result.ids.length || (db.through > 0 && result.lines.some((line) => line.time < db.through))) {
          // A server may have removed the checkpoint message during moderation.
          if (baseline && index < 0) {
            recovered.clear();
            if (db.through) for (const event of events) if (event.archiveId && event.time > db.through) recovered.add(event.archiveId);
          }
          this.page = undefined;
          if (!older) {
            db.cursor = newest ?? "";
            db.through = latest;
          }
          this.ingest(events, false, recovered);
          db.save();
          this.update({ cursor: result.cursor, loading: false, loaded: true, storageError: db.error });
          return result.cursor;
        }
        before = result.cursor;
      }
    } catch (e) {
      if (generation !== this.generation) return;
      this.page = undefined;
      this.update({ loading: false, historyError: e instanceof Error ? e.message : "Archive unavailable" });
    }
  }
  async picture(file?: File | null) {
    const room = this.currentRoom(),
      generation = this.generation,
      version = ++this.avatarVersion;
    const check = () => {
      if (generation !== this.generation || this.currentRoom() !== room) throw Error("Room changed");
      if (file !== undefined) this.requireOwner(room);
    };
    try {
      const picture = await roomPicture(this.transport().iq, room, check, file);
      check();
      if (version === this.avatarVersion) this.update({ picture, pictureError: "" });
    } catch (e) {
      if (generation === this.generation && version === this.avatarVersion) this.update({ pictureError: e instanceof Error ? e.message : "Avatar unavailable" });
    }
  }
  private peer(visit: string) {
    const m = this.state.members.find((m) => m.visit === visit);
    if (!m || m.nick === this.state.nick || (m.jid && this.blocked(m.jid))) throw Error("Participant unavailable");
    return m;
  }
  whisper(visit: string, body: string) {
    if (!body.trim()) return;
    const m = this.peer(visit);
    const id = crypto.randomUUID();
    const msg = el(NS.CLIENT, "message", { to: `${this.currentRoom()}/${m.nick}`, type: "chat", id });
    msg.appendChild(el(NS.CLIENT, "body", {}, body));
    msg.appendChild(el(USER, "x"));
    this.send(msg);
    this.update({ whispers: [...this.state.whispers, { visit, nick: m.nick, id, body, outgoing: true, read: true }] });
  }
  readPrivate(visit: string) {
    if (this.state.whispers.some((w) => w.visit === visit && !w.read)) this.update({ whispers: this.state.whispers.map((w) => (w.visit === visit ? { ...w, read: true } : w)) });
  }
  requestVoice() {
    if (!this.state.members.some((m) => m.nick === this.state.nick && m.role === "visitor")) throw Error("Only visitors need voice");
    this.send(voiceForm(this.currentRoom()));
  }
  answerVoice(request: Voice, approve: boolean) {
    this.moderator();
    const member = this.state.members.find((m) => m.visit === request.visit);
    if (member?.role !== "visitor" || !this.state.requests.includes(request)) throw Error("Request expired");
    if (approve) this.send(voiceForm(this.currentRoom(), request));
    this.update({ requests: this.state.requests.filter((r) => r !== request) });
  }
  private roomControl(root: Element, nick: string, type: string | null) {
    const s = this.state;
    const m = s.members.find((member) => member.nick === nick);
    if (!nick) {
      const voice = parseVoice(root);
      if (voice && s.members.some((user) => user.nick === s.nick && user.role === "moderator")) {
        const visitor = s.members.find((user) => user.nick === voice.nick && user.role === "visitor" && (!user.jid || user.jid === voice.jid.split("/")[0]));
        if (visitor) this.update({ requests: [...s.requests.filter((r) => r.visit !== visitor.visit), { ...voice, visit: visitor.visit }] });
        return true;
      }
      if (child(child(root, "vcard-temp:x:update", "x"), "vcard-temp:x:update", "photo") || child(root, USER, "x")?.getElementsByTagNameNS(USER, "status")[0]?.getAttribute("code") === "104") void this.picture();
    }
    if (!m || nick === s.nick) return false;
    if (type === "chat" || !type || type === "normal") {
      const body = child(root, NS.CLIENT, "body")?.textContent;
      const id = root.getAttribute("id") || crypto.randomUUID();
      if (body && !(m.jid && this.blocked(m.jid)) && !s.whispers.some((w) => w.visit === m.visit && w.id === id)) this.update({ whispers: [...s.whispers, { visit: m.visit, nick, id, body, outgoing: false, read: false }] });
      return true;
    }
    const displayed = child(root, NS.MARKERS, "displayed")?.getAttribute("id");
    if (type === "groupchat" && displayed && s.stableIds && !child(root, NS.CLIENT, "body")) {
      const identity = (s.occupants && m.occupant) || m.jid;
      if (!identity) return true;
      const index = s.lines.findIndex((line) => line.roomId === displayed);
      const previous = s.readers.get(identity);
      if (index >= 0 && (!previous || index > s.lines.findIndex((line) => line.roomId === previous))) this.update({ readers: new Map(s.readers).set(identity, displayed) });
      return true;
    }
    return false;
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
    for (const timer of this.typingTimers.values()) clearTimeout(timer);
    this.typingTimers.clear();
    this.lastTyping = 0;
    this.events = [];
    this.storage = new RoomStorage("");
    this.lastDisplayed = "";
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
    this.storage = new RoomStorage(this.account ? JSON.stringify(["room-v1", this.account, room]) : "");
    this.update({ ...emptyHistory, ...this.counts(), preference: this.storage.preference, markers: this.storage.markers, room, nick, phase: "joining", error: "", lines: [], members: [], subject: "" });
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
  changeNickname(value: string) {
    const room = this.currentRoom();
    const nick = value.trim();
    if (!nick || nick.includes("/")) throw Error("Enter a nickname without slashes");
    if (nick === this.state.nick) return;
    this.update({ error: "" });
    this.send(el(NS.CLIENT, "presence", { to: `${room}/${nick}` }));
  }
  setSubject(value: string) {
    const msg = this.message();
    msg.appendChild(el(NS.CLIENT, "subject", {}, value.trim()));
    this.update({ error: "" });
    this.send(msg);
  }
  canModerate(line: RoomLine) {
    return !!(this.state.moderation && line.nick && line.roomId && !line.removed && !this.mine(line) && this.state.members.some((m) => m.nick === this.state.nick && m.role === "moderator"));
  }
  async moderateMessage(key: string, reason: string) {
    this.moderator();
    const line = this.original(key);
    if (!this.canModerate(line) || !line.roomId) throw Error("Message cannot be moderated");
    const payload = moderationRequest(this.state.moderation, line.roomId, reason);
    await this.transport().iq.request({ type: "set", to: this.currentRoom(), payload });
  }
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastTyping = 0;
  typing(active: boolean) {
    if (this.state.phase !== "joined" || this.state.members.find((m) => m.nick === this.state.nick)?.role === "visitor") return;
    if (active ? Date.now() - this.lastTyping < 4000 : !this.lastTyping) return;
    try {
      const msg = this.message();
      msg.appendChild(el(NS.CHAT_STATES, active ? "composing" : "paused"));
      msg.appendChild(el(NS.HINTS, "no-store"));
      this.send(msg);
      this.lastTyping = active ? Date.now() : 0;
    } catch {
      /* A typing hint can be dropped during reconnect. */
    }
  }
  private trackTyping(nick: string, active: boolean) {
    const timer = this.typingTimers.get(nick);
    if (!timer && !active) return;
    clearTimeout(timer);
    if (active)
      this.typingTimers.set(
        nick,
        setTimeout(() => this.trackTyping(nick, false), 10000),
      );
    else this.typingTimers.delete(nick);
    this.update({ typing: Array.from(this.typingTimers.keys()) });
  }
  private message() {
    const room = this.currentRoom();
    if (this.state.members.find((m) => m.nick === this.state.nick)?.role === "visitor") throw Error("You don’t have voice in this room");
    const id = crypto.randomUUID();
    const msg = el(NS.CLIENT, "message", { type: "groupchat", to: room, id });
    msg.appendChild(el(NS.SID, "origin-id", { id }));
    return msg;
  }
  private original(key: string) {
    const target = this.state.lines.find((l) => l.key === key);
    if (!target || target.removed) throw Error("Message no longer available");
    return target;
  }
  post(text: string, action?: { kind: "reply" | "edit"; key: string }) {
    if (!text.trim()) return;
    const msg = this.message();
    let prefix = "";
    if (action) {
      const line = this.original(action.key);
      if (action.kind === "edit") {
        if (!this.mine(line) || !line.senderId || line.url || line.nick !== this.state.nick) throw Error("Cannot edit this message");
        appendCorrection(msg, line.senderId);
      } else {
        if (!line.archiveId) throw Error("Missing room message ID");
        const target = { id: line.archiveId, to: `${this.state.room}/${line.nick}`, body: line.body };
        prefix = createReplyFallback(target);
        appendReply(msg, target, prefix);
      }
    }
    msg.appendChild(el(NS.CLIENT, "body", {}, prefix + text));
    if (action?.kind !== "edit") msg.appendChild(el(NS.MARKERS, "markable"));
    this.send(msg);
  }
  react(key: string, emoji: string) {
    const line = this.original(key);
    if (!line.archiveId) throw Error("Missing room message ID");
    const msg = this.message();
    const reactions = el(NS.REACTIONS, "reactions", { id: line.archiveId });
    for (const value of toggleEmoji(this.myVotes(line), emoji)) reactions.appendChild(el(NS.REACTIONS, "reaction", {}, value));
    msg.appendChild(reactions);
    msg.appendChild(el(NS.HINTS, "store"));
    this.send(msg);
  }
  retract(key: string) {
    const line = this.original(key);
    if (!line.archiveId || !this.canRetract(line)) throw Error("Cannot verify message ownership");
    const msg = this.message();
    msg.appendChild(el(NS.RETRACT, "retract", { id: line.archiveId }));
    msg.appendChild(el(NS.FALLBACK, "fallback", { for: NS.RETRACT }));
    msg.appendChild(el(NS.CLIENT, "body", {}, "A previous message was retracted."));
    msg.appendChild(el(NS.HINTS, "store"));
    this.send(msg);
  }
  async shareFile(options: UploadOptions) {
    const room = this.currentRoom(),
      generation = this.generation;
    const { url } = await uploadFile(this.transport().iq, options);
    if (options.signal?.aborted || this.generation !== generation || room !== this.currentRoom()) throw Error("Room changed during upload");
    const msg = this.message();
    msg.appendChild(el(NS.CLIENT, "body", {}, url));
    const x = el(NS.OOB, "x");
    x.appendChild(el(NS.OOB, "url", {}, url));
    msg.appendChild(x);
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
  private moderator() {
    this.currentRoom();
    const me = this.state.members.find((m) => m.nick === this.state.nick);
    if (me?.role !== "moderator") throw Error("Moderator access required");
    return me;
  }
  private requireList(list: ListKind) {
    const me = this.moderator();
    if (me.affiliation !== "owner" && !(me.affiliation === "admin" && list !== "admin" && list !== "owner")) throw Error("Insufficient room privileges");
    return me;
  }
  async affiliations(list: ListKind) {
    this.requireList(list);
    const generation = this.generation;
    const query = el(ADMIN, "query");
    query.appendChild(el(ADMIN, "item", { affiliation: list }));
    const response = await this.transport().iq.request({ to: this.currentRoom(), type: "get", payload: query });
    if (generation !== this.generation) throw Error("Room changed");
    this.requireList(list);
    const result = child(response, ADMIN, "query");
    if (!result) throw Error("Invalid room list");
    return Array.from(result.children).flatMap((item) => {
      const jid = item.getAttribute("jid")?.split("/")[0];
      if (!jid || item.namespaceURI !== ADMIN || item.localName !== "item" || item.getAttribute("affiliation") !== list) return [];
      return [{ jid, reason: child(item, ADMIN, "reason")?.textContent ?? "" }];
    });
  }
  async moderate(target: Member, action: ModerationAction, reason: string) {
    const me = this.moderator();
    const current = this.state.members.find((m) => m.visit === target.visit);
    if (!current || current.nick !== target.nick || current.jid !== target.jid || current.role !== target.role || current.affiliation !== target.affiliation || !actionsFor(me, current).includes(action))
      throw Error("Participant or permissions changed. Select again.");
    const change = changes[action];
    let attrs: Record<string, string>;
    if ("role" in change) attrs = { nick: current.nick, role: change.role };
    else {
      if (!current.jid) throw Error("Account address unavailable");
      attrs = { jid: current.jid, affiliation: change.affiliation };
    }
    await this.adminSet(attrs, reason);
  }
  async removeAffiliation(list: ListKind, jid: string, reason: string) {
    const generation = this.generation;
    const me = this.requireList(list);
    const currentList = await this.affiliations(list);
    if (list === "owner" && (currentList.length < 2 || !this.account || jid === this.account)) throw Error("Keep your own ownership and at least one owner");
    if (!jid || jid === me.jid || !currentList.some((row) => row.jid === jid) || generation !== this.generation) throw Error("Room list changed. Refresh and try again.");
    this.requireList(list);
    await this.adminSet({ jid, affiliation: list === "owner" ? "admin" : list === "admin" ? "member" : "none" }, reason);
  }
  private async adminSet(attrs: Record<string, string>, reason: string) {
    const query = el(ADMIN, "query");
    const item = el(ADMIN, "item", attrs);
    if (reason.trim()) item.appendChild(el(ADMIN, "reason", {}, reason.trim()));
    query.appendChild(item);
    await this.transport().iq.request({ type: "set", to: this.currentRoom(), payload: query });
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
      if (!nick && s.phase === "joined" && child(child(root, "vcard-temp:x:update", "x"), "vcard-temp:x:update", "photo")) {
        void this.picture();
        return true;
      }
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
        this.trackTyping(nick, false);
        if (s.requests.some((r) => r.nick === nick)) this.update({ requests: s.requests.filter((r) => r.nick !== nick) });
        const renamed = codes.has("303") && item?.getAttribute("nick");
        const cause = codes.has("301") ? "banned" : codes.has("307") ? "kicked" : codes.has("321") ? "removed after an affiliation change" : codes.has("322") ? "removed because membership is required" : "";
        const reason = child(item, USER, "reason")?.textContent?.trim();
        const detail = reason ? ` — ${reason}` : "";
        if ((self || nick === s.nick) && !renamed) {
          this.resetRoom(child(x, USER, "destroy") ? "Room destroyed" : cause ? `You were ${cause}${detail}` : "");
        } else this.update({ members, nick: (self || nick === s.nick) && renamed ? renamed : s.nick, moderationNotice: cause ? `${nick} was ${cause}${detail}` : s.moderationNotice });
      } else if (!type && item) {
        const previous = s.members.find((m) => m.nick === nick);
        const occupant = child(root, OCCUPANT, "occupant-id")?.getAttribute("id") || previous?.occupant;
        members.push({ nick, jid: item.getAttribute("jid")?.split("/")[0], occupant, visit: previous?.visit ?? crypto.randomUUID(), role: item.getAttribute("role") ?? "", affiliation: item.getAttribute("affiliation") ?? "" });
        const reason = child(item, USER, "reason")?.textContent?.trim();
        this.update({
          members,
          requests: self && item.getAttribute("role") !== "moderator" ? [] : s.requests.filter((r) => members.some((m) => m.visit === r.visit && m.role === "visitor")),
          nick: self ? nick : s.nick,
          moderationNotice: reason ? `${nick} — ${reason}` : s.moderationNotice,
        });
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
    if (s.phase === "joined" && this.roomControl(root, nick, type)) return true;
    if (child(x, USER, "decline")) this.update({ error: "Invitation declined" });
    if (type !== "groupchat") return true;
    const subject = child(root, NS.CLIENT, "subject");
    if (subject && !child(root, NS.CLIENT, "body") && !child(root, NS.CLIENT, "thread")) this.update({ subject: subject.textContent ?? "" });
    if (nick && nick !== s.nick && !child(root, NS.DELAY, "delay") && s.members.some((m) => m.nick === nick)) {
      if (child(root, NS.CLIENT, "body") || ["active", "paused", "inactive", "gone"].some((name) => child(root, NS.CHAT_STATES, name))) this.trackTyping(nick, false);
      else if (child(root, NS.CHAT_STATES, "composing")) this.trackTyping(nick, true);
    }
    const line = roomLine(root, room);
    if (line) {
      if (!line.delayed) line.visit = s.members.find((m) => m.nick === nick)?.visit;
      this.ingest([line], true);
    }
    return true;
  }
}
