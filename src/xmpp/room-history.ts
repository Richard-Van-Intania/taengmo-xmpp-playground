import { parseCorrection } from "./correction";
import type { IQManager } from "./iq";
import { NS } from "./namespaces";
import { type MessageReaction, parseReactions } from "./reactions";
import { type MessageReply, parseReply } from "./reply";
import { parseRetraction, parseRetractionTombstone } from "./retraction";
import { type Moderation, moderationEvent } from "./room-moderation";
import { isTrustedUploadUrl } from "./upload";

export const OCCUPANT = "urn:xmpp:occupant-id:0";
export type RoomLine = {
  roomId?: string;
  moderation?: Moderation;
  occupant?: string;
  visit?: string;
  reply?: MessageReply | null;
  url?: string;
  reaction?: MessageReaction | null;
  replace?: string | null;
  retract?: string | null;
  removed?: boolean;
  edited?: boolean;
  votes?: Map<string, string[]>;
  key: string;
  nick: string;
  body: string;
  time: number;
  archiveId?: string;
  senderId?: string;
  delayed: boolean;
};
export function child(root: Element | undefined, ns: string, name: string) {
  return root && Array.from(root.children).find((c) => c.namespaceURI === ns && c.localName === name);
}
export function roomLine(root: Element, room: string, archiveId?: string, stamp?: string | null): RoomLine | null {
  const from = root.getAttribute("from") ?? "";
  if (root.getAttribute("type") !== "groupchat" || from.split("/")[0] !== room) return null;
  const nick = from.slice(room.length + 1);
  const { body, reply } = parseReply(root, child(root, NS.CLIENT, "body")?.textContent ?? null);
  const moderation = moderationEvent(root, room, !!archiveId);
  if (moderation === null) return null;
  const retract = moderation?.target ?? parseRetraction(root);
  const removed = !!(moderation && !retract) || !!parseRetractionTombstone(root);
  const reaction = parseReactions(root);
  const replace = parseCorrection(root);
  const link = child(child(root, NS.OOB, "x"), NS.OOB, "url")?.textContent;
  const url = link && isTrustedUploadUrl(link) ? link : undefined;
  if (!body && !url && !removed && !reaction && !retract) return null;
  const occupant = child(root, OCCUPANT, "occupant-id")?.getAttribute("id") || undefined;
  const delay = stamp ?? child(root, NS.DELAY, "delay")?.getAttribute("stamp");
  const time = Date.parse(delay ?? "");
  if (archiveId && !Number.isFinite(time)) return null;
  const sid = Array.from(root.children)
    .find((c) => c.namespaceURI === NS.SID && c.localName === "stanza-id" && c.getAttribute("by") === room)
    ?.getAttribute("id");
  const id = archiveId || sid || undefined;
  const senderId = root.getAttribute("id") || child(root, NS.SID, "origin-id")?.getAttribute("id") || undefined;
  return {
    key: id ? `room:${id}` : JSON.stringify([nick, senderId || crypto.randomUUID()]),
    archiveId: id,
    roomId: sid || archiveId,
    moderation: moderation?.detail,
    senderId,
    nick,
    body: removed || retract ? "" : (body ?? ""),
    reply,
    replace,
    reaction,
    retract,
    url,
    removed,
    occupant,
    time: Number.isFinite(time) ? time : Date.now(),
    delayed: !!delay,
  };
}

// A live echo can arrive while its archive page is in flight.
export function mergeRoomLines(previous: RoomLine[], incoming: RoomLine[]) {
  const next = [...previous];
  for (const line of incoming) {
    const index = next.findIndex((old) => {
      if (old.archiveId && line.archiveId) return old.archiveId === line.archiveId;
      if (old.nick !== line.nick) return false;
      if (old.visit && line.visit && old.visit !== line.visit) return false;
      if (old.occupant && line.occupant && old.occupant !== line.occupant) return false;
      if (old.senderId && line.senderId) return old.senderId === line.senderId;
      if (old.reaction || line.reaction || old.replace || line.replace || old.retract || line.retract) return false;
      return old.delayed && line.delayed && old.body === line.body && old.time === line.time;
    });
    if (index === -1) next.push(line);
    else if (line.archiveId || line.delayed) {
      const old = next[index];
      next[index] = {
        ...old,
        roomId: old.roomId ?? line.roomId,
        moderation: line.moderation ?? old.moderation,
        removed: old.removed || line.removed,
        occupant: old.occupant ?? line.occupant,
        visit: old.visit ?? line.visit,
        archiveId: line.archiveId ?? old.archiveId,
        senderId: line.senderId ?? old.senderId,
        time: line.delayed ? line.time : old.time,
      };
    }
  }
  return next.sort((a, b) => a.time - b.time);
}

export type RoomIdentity = { occupants: boolean; publicJids: boolean };
export function actor(line: Pick<RoomLine, "nick" | "occupant" | "visit">, identity: RoomIdentity) {
  if (identity.occupants && line.occupant) return `id:${line.occupant}`;
  return line.visit ? `visit:${line.visit}` : `nick:${line.nick}`;
}
export function sameAuthor(a: RoomLine, b: RoomLine, identity: RoomIdentity, retract = false) {
  if (!a.nick || !b.nick) return false;
  if (identity.occupants && a.occupant && b.occupant) return a.occupant === b.occupant && (retract || a.nick === b.nick);
  if (retract && !identity.publicJids) return false;
  return a.nick === b.nick && !!a.visit && a.visit === b.visit;
}
// Keep control stanzas until older pages arrive, then replay against the original IDs.
// A retraction can arrive before an older page containing its target.
// Keep the control events when rebuilding the visible room timeline.
export function projectRoom(events: RoomLine[], identity: RoomIdentity) {
  const lines: RoomLine[] = [];
  const byRoom = new Map<string, RoomLine>();
  const byStanza = new Map<string, RoomLine>();
  const bySender = new Map<string, RoomLine>();
  const senderKey = (nick: string, id: string) => JSON.stringify([nick, id]);
  for (const e of events) {
    if (e.retract || e.replace || e.reaction) continue;
    const line = { ...e };
    lines.push(line);
    if (e.roomId) byStanza.set(e.roomId, line);
    if (e.archiveId) byRoom.set(e.archiveId, line);
    if (e.senderId) bySender.set(senderKey(e.nick, e.senderId), line);
  }
  for (const e of events) {
    if (e.moderation && e.retract && !e.nick) {
      const target = byStanza.get(e.retract);
      if (target) {
        target.removed = true;
        target.moderation = e.moderation;
      } else if (!lines.some((l) => l.removed && l.retract === e.retract)) lines.push({ ...e, removed: true });
      continue;
    }
    if (!e.nick) continue;
    if (e.retract) {
      const target = byRoom.get(e.retract);
      if (target && sameAuthor(target, e, identity, true)) target.removed = true;
    } else if (e.reaction) {
      const target = byRoom.get(e.reaction.messageId);
      if (!target || target.removed) continue;
      target.votes ??= new Map();
      target.votes.set(actor(e, identity), e.reaction.emojis);
    } else if (e.replace) {
      const target = bySender.get(senderKey(e.nick, e.replace));
      if (!target || target.removed || !sameAuthor(target, e, identity) || !e.body) continue;
      target.body = e.body;
      target.edited = true;
      target.url = undefined;
      if (e.senderId) bySender.set(senderKey(e.nick, e.senderId), target);
    }
  }
  for (const line of lines)
    if (line.removed) {
      line.body = "";
      line.url = undefined;
      line.reply = null;
      line.votes = undefined;
    }
  return lines.sort((a, b) => a.time - b.time);
}
export function mentions(body: string, nick: string) {
  if (!nick) return false;
  const escaped = nick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s(])@${escaped}(?=$|[\\s.,!?:;)])`, "iu").test(body);
}

export class RoomPage {
  private id = crypto.randomUUID();
  private lines: RoomLine[] = [];
  private ids: string[] = [];
  private latest = 0;
  constructor(private room: string) {}
  collect(root: Element) {
    if (root.localName !== "message" || root.namespaceURI !== NS.CLIENT || root.getAttribute("from") !== this.room) return false;
    const result = child(root, NS.MAM, "result");
    if (!result || result.getAttribute("queryid") !== this.id) return false;
    const id = result.getAttribute("id");
    const forwarded = child(result, NS.FORWARD, "forwarded");
    const message = child(forwarded, NS.CLIENT, "message");
    const stamp = child(forwarded, NS.DELAY, "delay")?.getAttribute("stamp");
    if (id) this.ids.push(id);
    if (id && message && stamp) {
      const time = Date.parse(stamp);
      if (Number.isFinite(time)) this.latest = Math.max(time, this.latest);
      const line = roomLine(message, this.room, id, stamp);
      if (line) this.lines.push(line);
    }
    return true;
  }
  async query(iq: IQManager, before: string) {
    const query = document.createElementNS(NS.MAM, "query");
    query.setAttribute("queryid", this.id);
    const set = document.createElementNS(NS.RSM, "set");
    for (const [tag, text] of [
      ["max", "20"],
      ["before", before],
    ]) {
      const element = document.createElementNS(NS.RSM, tag);
      element.textContent = text;
      set.appendChild(element);
    }
    query.appendChild(set);
    const response = await iq.request({ type: "set", to: this.room, payload: query, timeout: 15000 });
    const fin = child(response, NS.MAM, "fin");
    if (!fin) throw Error("Missing room archive confirmation");
    const first = child(child(fin, NS.RSM, "set"), NS.RSM, "first")?.textContent;
    const complete = ["true", "1"].includes(fin.getAttribute("complete") ?? "");
    return { latest: this.latest, ids: this.ids, lines: this.lines, cursor: !complete && first && first !== before ? first : null };
  }
}
