import type { IQManager } from "./iq";
import { NS } from "./namespaces";
import { child } from "./room-history";

export type Preference = "mentions" | "all" | "mute";
export type Voice = { nick: string; jid: string; visit: string };
export type Whisper = { id: string; visit: string; nick: string; outgoing: boolean; body: string; read: boolean };
export const defaults = {
  whispers: [] as Whisper[],
  requests: [] as Voice[],
  picture: "",
  pictureError: "",
  readers: new Map<string, string>(),
  markers: false,
  stableIds: false,
  preference: "mentions" as Preference,
  storageError: false,
};
// Browser-local room state can diverge between tabs. Use transactional
// updates if multiple writers must preserve every unread event.
export class RoomStorage {
  cursor: string | null = null;
  through = 0;
  seen = new Set<string>();
  pending = new Map<string, boolean>();
  preference: Preference = "mentions";
  markers = false;
  error = false;
  constructor(private key: string) {
    if (!key) return;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (Number.isFinite(data.through)) this.through = data.through;
      if (typeof data.cursor === "string") this.cursor = data.cursor;
      if (data.preference === "all" || data.preference === "mute") this.preference = data.preference;
      this.markers = data.markers === true;
      for (const id of data.seen ?? []) if (typeof id === "string") this.seen.add(id);
      for (const [id, mention] of data.pending ?? []) if (typeof id === "string") this.pending.set(id, mention === true);
    } catch {
      this.error = true;
    }
  }
  save() {
    if (!this.key) return;
    try {
      const { cursor, preference, markers } = this;
      localStorage.setItem(this.key, JSON.stringify({ cursor, through: this.through, preference, markers, pending: [...this.pending], seen: [...this.seen].slice(-3000) }));
      this.error = false;
    } catch {
      this.error = true;
    }
  }
}
const formType = `${NS.MUC}#request`;
export function voiceForm(room: string, voice?: Voice) {
  const msg = document.createElementNS(NS.CLIENT, "message");
  msg.setAttribute("to", room);
  msg.setAttribute("id", crypto.randomUUID());
  const form = msg.appendChild(document.createElementNS(NS.DATA_FORMS, "x"));
  form.setAttribute("type", "submit");
  function field(name: string, value: string) {
    const f = form.appendChild(document.createElementNS(NS.DATA_FORMS, "field"));
    f.setAttribute("var", name);
    if (name === "FORM_TYPE") f.setAttribute("type", "hidden");
    f.appendChild(document.createElementNS(NS.DATA_FORMS, "value")).textContent = value;
  }
  field("FORM_TYPE", formType);
  field("muc#role", "participant");
  if (voice) {
    field("muc#jid", voice.jid);
    field("muc#roomnick", voice.nick);
    field("muc#request_allow", "true");
  }
  return msg;
}
export function parseVoice(root: Element) {
  const form = child(root, NS.DATA_FORMS, "x");
  if (form?.getAttribute("type") !== "form") return;
  const fields = new Map(
    Array.from(form.children)
      .filter((c) => c.namespaceURI === NS.DATA_FORMS && c.localName === "field")
      .map((f) => [f.getAttribute("var"), child(f, NS.DATA_FORMS, "value")?.textContent]),
  );
  if (fields.get("FORM_TYPE") !== formType || fields.get("muc#role") !== "participant") return;
  const nick = fields.get("muc#roomnick"),
    jid = fields.get("muc#jid");
  if (nick && jid) return { nick, jid };
}
async function png(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5000000) throw Error("Choose a PNG, JPEG or WebP up to 5 MB");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const size = Math.min(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw Error("Image conversion unavailable");
    context.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 128, 128);
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    bitmap.close();
  }
}
export async function roomPicture(iq: IQManager, room: string, check: () => void, file?: File | null) {
  const card = () => document.createElementNS(NS.VCARD, "vCard");
  const encoded = file ? await png(file) : "";
  check();
  let record: Element;
  try {
    const response = await iq.request({ type: "get", to: room, payload: card() });
    const current = child(response, NS.VCARD, "vCard");
    if (!current) throw Error("Invalid room vCard");
    record = current.cloneNode(true) as Element;
  } catch (e) {
    if (!(e instanceof Error) || e.message !== "item-not-found") throw e;
    record = card();
  }
  if (file !== undefined) {
    for (const c of Array.from(record.children)) if (c.namespaceURI === NS.VCARD && c.localName === "PHOTO") c.remove();
    if (encoded) {
      const photo = record.appendChild(document.createElementNS(NS.VCARD, "PHOTO"));
      photo.appendChild(document.createElementNS(NS.VCARD, "TYPE")).textContent = "image/png";
      photo.appendChild(document.createElementNS(NS.VCARD, "BINVAL")).textContent = encoded;
    }
    check();
    await iq.request({ type: "set", to: room, payload: record });
  }
  const photo = child(record, NS.VCARD, "PHOTO");
  const mime = child(photo, NS.VCARD, "TYPE")?.textContent ?? "image/png";
  const data = child(photo, NS.VCARD, "BINVAL")?.textContent?.replace(/\s/g, "");
  return data && data.length < 1500000 && /^image\/(png|jpeg|webp)$/.test(mime) && /^[a-zA-Z0-9+/]+=*$/.test(data) ? `data:${mime};base64,${data}` : "";
}
