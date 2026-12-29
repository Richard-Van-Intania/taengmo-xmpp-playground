import { NS } from "./namespaces";

const OWNER = `${NS.MUC}#owner`;
const FORM = `${NS.MUC}#roomconfig`;
const prefix = "muc#roomconfig_";
const labels = {
  mam: "Archive room messages",
  roomname: "Room name",
  roomdesc: "Description",
  persistentroom: "Keep room when empty",
  publicroom: "List room publicly",
  membersonly: "Members only",
  moderatedroom: "Moderated",
  maxusers: "Maximum participants",
  passwordprotectedroom: "Require password",
  roomsecret: "New password",
};
type Key = keyof typeof labels;
export type Changes = Partial<Record<Key, string>>;
type Control = { key: Key; label: string; value: string; toggle: boolean; options: { label: string; value: string }[] };
export type RoomSettings = { room: string; controls: Control[]; submit: (changes: Changes) => Element };

export function ownerQuery() {
  return document.createElementNS(OWNER, "query");
}
export function destroyQuery(reason: string) {
  const query = ownerQuery();
  const destroy = document.createElementNS(OWNER, "destroy");
  if (reason.trim()) {
    const text = document.createElementNS(OWNER, "reason");
    text.textContent = reason.trim();
    destroy.appendChild(text);
  }
  query.appendChild(destroy);
  return query;
}
function children(root: Element, name: string, ns: string = NS.DATA_FORMS) {
  return Array.from(root.children).filter((e) => e.namespaceURI === ns && e.localName === name);
}
export function parseRoomSettings(room: string, response: Element): RoomSettings {
  const query = children(response, "query", OWNER)[0];
  const form = query && children(query, "x").find((x) => x.getAttribute("type") === "form");
  if (!form) throw Error("No room configuration form returned");
  const fields = new Map<string, string[]>();
  const controls: Control[] = [];
  for (const field of children(form, "field")) {
    const name = field.getAttribute("var");
    if (!name || field.getAttribute("type") === "fixed") continue;
    const values = children(field, "value").map((v) => v.textContent ?? "");
    fields.set(name, values);
    if (!name.startsWith(prefix)) continue;
    const key = name.slice(prefix.length) as Key;
    if (!Object.hasOwn(labels, key)) continue;
    const toggle = ["mam", "persistentroom", "publicroom", "moderatedroom", "membersonly", "passwordprotectedroom"].includes(key);
    const raw = values[0] ?? "";
    const value = key === "roomsecret" ? "" : toggle ? (raw === "1" || raw === "true" ? "1" : "0") : raw;
    const options = children(field, "option").flatMap((o) => {
      const v = children(o, "value")[0]?.textContent;
      return v ? [{ value: v, label: o.getAttribute("label") || v }] : [];
    });
    controls.push({ key, label: labels[key], value, toggle, options });
  }
  if (fields.get("FORM_TYPE")?.[0] !== FORM) throw Error("Unexpected room configuration form");
  function submit(changes: Changes) {
    const values = new Map(fields);
    const password = controls.find((c) => c.key === "passwordprotectedroom");
    const enabled = (changes.passwordprotectedroom ?? password?.value) === "1";
    if (enabled && password?.value !== "1" && !changes.roomsecret?.trim()) throw Error("Enter a password to enable protection");
    for (const c of controls) {
      const next = changes[c.key];
      if (next === undefined || next === c.value) continue;
      if (c.key === "roomsecret" && !enabled) continue;
      if (c.options.length && !c.options.some((o) => o.value === next)) throw Error("Choose a supported value");
      if (c.key === "maxusers" && !c.options.length && !/^[1-9]\d*$/.test(next)) throw Error("Enter a positive participant limit");
      values.set(prefix + c.key, [next]);
    }
    // Do not clear a password that the server omitted from the form.
    if (!values.get(`${prefix}roomsecret`)?.[0]) values.delete(`${prefix}roomsecret`);
    if (!enabled && password?.value === "1") values.set(`${prefix}roomsecret`, [""]);
    const payload = ownerQuery();
    const x = document.createElementNS(NS.DATA_FORMS, "x");
    x.setAttribute("type", "submit");
    for (const [name, list] of values) {
      const field = document.createElementNS(NS.DATA_FORMS, "field");
      field.setAttribute("var", name);
      if (name === "FORM_TYPE") field.setAttribute("type", "hidden");
      for (const text of list) {
        const v = document.createElementNS(NS.DATA_FORMS, "value");
        v.textContent = text;
        field.appendChild(v);
      }
      x.appendChild(field);
    }
    payload.appendChild(x);
    return payload;
  }
  return { room, controls, submit };
}
