import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export type RoomLine = { key: string; nick: string; body: string; time: number; archiveId?: string; senderId?: string; delayed: boolean };
export function child(root: Element | undefined, ns: string, name: string) {
  return root && Array.from(root.children).find((c) => c.namespaceURI === ns && c.localName === name);
}
export function roomLine(root: Element, room: string, archiveId?: string, stamp?: string | null): RoomLine | null {
  const from = root.getAttribute("from") ?? "";
  if (root.getAttribute("type") !== "groupchat" || from.split("/")[0] !== room) return null;
  const nick = from.slice(room.length + 1);
  const body = child(root, NS.CLIENT, "body")?.textContent;
  if (!body) return null;
  const delay = stamp ?? child(root, NS.DELAY, "delay")?.getAttribute("stamp");
  const time = Date.parse(delay ?? "");
  if (archiveId && !Number.isFinite(time)) return null;
  const sid = Array.from(root.children)
    .find((c) => c.namespaceURI === NS.SID && c.localName === "stanza-id" && c.getAttribute("by") === room)
    ?.getAttribute("id");
  const id = archiveId || sid || undefined;
  const senderId = root.getAttribute("id") || child(root, NS.SID, "origin-id")?.getAttribute("id") || undefined;
  return { key: id ? `room:${id}` : JSON.stringify([nick, senderId || crypto.randomUUID()]), archiveId: id, senderId, nick, body, time: Number.isFinite(time) ? time : Date.now(), delayed: !!delay };
}

// A live echo can arrive while its archive page is in flight.
export function mergeRoomLines(previous: RoomLine[], incoming: RoomLine[]) {
  const next = [...previous];
  for (const line of incoming) {
    const index = next.findIndex((old) => {
      if (old.archiveId && line.archiveId) return old.archiveId === line.archiveId;
      if (old.nick !== line.nick) return false;
      if (old.senderId && line.senderId) return old.senderId === line.senderId;
      return old.delayed && line.delayed && old.body === line.body && old.time === line.time;
    });
    if (index === -1) next.push(line);
    else if (line.archiveId || line.delayed) {
      const old = next[index];
      next[index] = { ...old, archiveId: line.archiveId ?? old.archiveId, senderId: line.senderId ?? old.senderId, time: line.delayed ? line.time : old.time };
    }
  }
  return next.sort((a, b) => a.time - b.time);
}

export class RoomPage {
  private id = crypto.randomUUID();
  private lines: RoomLine[] = [];
  constructor(private room: string) {}
  collect(root: Element) {
    if (root.localName !== "message" || root.namespaceURI !== NS.CLIENT || root.getAttribute("from") !== this.room) return false;
    const result = child(root, NS.MAM, "result");
    if (!result || result.getAttribute("queryid") !== this.id) return false;
    const id = result.getAttribute("id");
    const forwarded = child(result, NS.FORWARD, "forwarded");
    const message = child(forwarded, NS.CLIENT, "message");
    const stamp = child(forwarded, NS.DELAY, "delay")?.getAttribute("stamp");
    if (id && message && stamp) {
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
    return { lines: this.lines, cursor: !complete && first && first !== before ? first : null };
  }
}
