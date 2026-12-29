import { NS } from "./namespaces";

const modern = "urn:xmpp:message-moderate:1";
const legacy = "urn:xmpp:message-moderate:0";
const fasten = "urn:xmpp:fasten:0";
const oldRetract = "urn:xmpp:message-retract:0";
export type Moderation = { by: string; reason: string };
export function moderationVersion(features: Set<string>) {
  return features.has(modern) ? modern : features.has(legacy) ? legacy : "";
}
export function moderationRequest(version: string, id: string, reason: string) {
  if (!id || !(version === modern || version === legacy)) throw Error("Room message moderation unavailable");
  const action = document.createElementNS(version, "moderate");
  action.appendChild(document.createElementNS(version === modern ? NS.RETRACT : oldRetract, "retract"));
  if (reason.trim()) action.appendChild(document.createElementNS(version, "reason")).textContent = reason.trim();
  const payload = version === legacy ? document.createElementNS(fasten, "apply-to") : action;
  if (payload !== action) payload.appendChild(action);
  payload.setAttribute("id", id);
  return payload;
}
function find(root: Element | undefined, ns: string, name: string) {
  return root && Array.from(root.children).find((c) => c.namespaceURI === ns && c.localName === name);
}
export function moderationEvent(root: Element, room: string, archived: boolean) {
  const retract = find(root, NS.RETRACT, "retract");
  const tomb = find(root, NS.RETRACT, "retracted");
  const apply = find(root, fasten, "apply-to");
  const old = find(apply, legacy, "moderated");
  const legacyTomb = find(root, legacy, "moderated");
  const marker = find(retract ?? tomb, modern, "moderated") ?? old ?? legacyTomb;
  if (!marker) return;
  const isTomb = !!(tomb || legacyTomb);
  if (isTomb) {
    if (!archived || retract || apply || (legacyTomb && !find(legacyTomb, oldRetract, "retracted"))) return null;
  } else if (root.getAttribute("from") !== room || (old && !find(old, oldRetract, "retract"))) return null;
  const target = (retract ?? apply)?.getAttribute("id");
  if (!isTomb && !target) return null;
  const by = marker.getAttribute("by") ?? "";
  const reason = (find(retract ?? tomb, NS.RETRACT, "reason") ?? find(marker, marker.namespaceURI ?? "", "reason"))?.textContent?.trim() ?? "";
  return { target, detail: { by: by.startsWith(`${room}/`) ? by.slice(room.length + 1) : by, reason } };
}
