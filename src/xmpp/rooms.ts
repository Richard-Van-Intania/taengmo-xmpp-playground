import type { IQManager } from "./iq";
import { MucSession } from "./muc";
import { NS } from "./namespaces";

type Transport = () => { socket: WebSocket; iq: IQManager };
export class Rooms {
  notify = false;
  private account = "";
  readonly lobby: MucSession;
  private sessions = new Map<string, MucSession>();
  private active = "";
  private listeners = new Set<() => void>();
  private view = { active: "", rooms: [] as MucSession[] };
  private restore: { room: string; nick: string; draft: string }[] = [];
  private preferred = "";
  selection = "";
  constructor(
    private transport: Transport,
    private blocked: (jid: string) => boolean,
  ) {
    this.lobby = new MucSession(transport, blocked);
    this.lobby.onAutojoin = (items) => {
      for (const { room, nick } of items) {
        if (this.sessions.has(room)) continue;
        this.open(room, nick, "", true, true);
      }
    };
  }
  get bookmarks() {
    return this.lobby.bookmarks;
  }
  snapshot = () => this.view;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private publish() {
    this.view = { active: this.active, rooms: Array.from(this.sessions.values()) };
    for (const fn of this.listeners) fn();
  }
  setService(service: string) {
    this.lobby.setService(service);
  }
  select(room: string) {
    if (room && !this.sessions.has(room)) return;
    this.active = room;
    this.publish();
  }
  open(name: string, nick: string, password = "", existingOnly = false, background = false) {
    const service = this.lobby.snapshot().service;
    const raw = name.trim().toLowerCase();
    const room = raw.includes("@") ? raw : `${raw}@${service}`;
    const current = this.sessions.get(room);
    if (current) {
      if (!background) this.select(room);
      if (current.snapshot().phase === "idle" && !background) current.join(room, nick, password, existingOnly);
      return;
    }
    const session = new MucSession(this.transport, this.blocked, this.account);
    session.setService(service);
    session.retryStore = this.bookmarks;
    session.onMention = (from, mention) => {
      if (!this.notify || typeof Notification === "undefined" || Notification.permission !== "granted") return;
      if (this.active === room && document.visibilityState === "visible" && document.hasFocus()) return;
      try {
        const n = new Notification(mention ? "Room mention" : "Room message", { body: !mention ? `${from} posted in ${room}` : `${from} mentioned you in ${room}`, tag: `mention-${room}` });
        n.onclick = () => {
          window.focus();
          if (this.sessions.get(room) === session) this.select(room);
          n.close();
        };
      } catch {
        /* The in-app badge remains available. */
      }
    };
    if (background) session.attemptAutojoin(room, nick, 1);
    else session.join(room, nick, password, existingOnly);
    this.sessions.set(room, session);
    if (!background || !this.active || room === this.preferred) this.active = room;
    let phase = session.snapshot().phase;
    session.subscribe(() => {
      if (this.sessions.get(room) !== session) return;
      const next = session.snapshot().phase;
      const previous = phase;
      phase = next;
      if (next === "idle" && !session.snapshot().error) {
        this.close(room);
        return;
      }
      if (next === "joined" && previous !== "joined") {
        this.lobby.dismissInvite(room);
        if (this.account) void session.picture();
        void session.checkIdentity();
        void session.history();
      }
      this.publish();
    });
    this.publish();
  }
  close(room: string) {
    const session = this.sessions.get(room);
    if (session?.snapshot().phase !== "idle") return;
    this.sessions.delete(room);
    session.resetRoom();
    if (this.active === room) this.active = this.sessions.keys().next().value ?? "";
    this.publish();
  }
  handle(root: Element) {
    const room = root.getAttribute("from")?.split("/")[0];
    const session = room ? this.sessions.get(room) : undefined;
    if (session && session.snapshot().phase !== "idle") return session.handle(root);
    if (root.localName === "message" && Array.from(root.children).some((c) => c.namespaceURI === NS.MAM && c.localName === "result")) return false;
    return this.lobby.handle(root);
  }
  resetRoom(recover = false) {
    this.restore = [];
    this.selection = "";
    this.preferred = recover ? this.active : "";
    const old = Array.from(this.sessions.values());
    this.sessions.clear();
    this.active = "";
    for (const session of old) {
      const { phase, room, nick } = session.snapshot();
      if (recover && phase === "joined") this.restore.push({ room, nick, draft: session.draft });
      session.resetRoom();
    }
    this.lobby.resetRoom();
    this.publish();
  }
  startBookmarks(jid: string, resumed = false) {
    this.account = jid.split("/")[0];
    if (resumed) {
      for (const session of this.sessions.values()) {
        const s = session.snapshot();
        if (s.phase === "joined" && (!s.loaded || s.historyError)) void session.history();
      }
    } else {
      for (const { room, nick, draft } of this.restore.splice(0)) {
        this.open(room, nick, "", true, true);
        const session = this.sessions.get(room);
        if (session) {
          session.draft = draft;
        }
      }
    }
    this.lobby.startBookmarks(jid, resumed);
  }
}
