import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export interface UserProfile {
  fullName: string;
  nickname: string;
  email: string;
  organization: string;
  title: string;
  about: string;
}

const fields = {
  fullName: "FN",
  nickname: "NICKNAME",
  email: "EMAIL",
  organization: "ORG",
  title: "TITLE",
  about: "DESC",
} as const;

function create(tag: string) {
  return document.createElementNS(NS.VCARD, tag);
}

function children(parent: Element, tag: string) {
  return Array.from(parent.children).filter((child) => child.namespaceURI === NS.VCARD && child.localName === tag);
}

function field(card: Element, tag: string) {
  const entries = children(card, tag);
  return tag === "EMAIL" ? (entries.find((entry) => children(entry, "PREF").length) ?? entries[0]) : entries[0];
}

function decode(card: Element): UserProfile {
  const text = (tag: string, nested?: string) => {
    const entry = field(card, tag);
    if (!entry) return "";
    if (!nested) return entry.textContent ?? "";
    const value = children(entry, nested)[0];
    // Older clients sometimes store an email as plain text.
    return value?.textContent ?? (entry.children.length ? "" : (entry.textContent ?? ""));
  };
  return {
    fullName: text("FN"),
    nickname: text("NICKNAME"),
    email: text("EMAIL", "USERID"),
    organization: text("ORG", "ORGNAME"),
    title: text("TITLE"),
    about: text("DESC"),
  };
}

// XEP-0054: omit "to" for our own vCard. A contact lookup targets their bare JID.
async function readCard(iq: IQManager, account: string, peer?: string) {
  const self = !peer || peer === account;
  try {
    const result = await iq.request({
      type: "get",
      payload: create("vCard"),
      ...(self ? { expectedFrom: account } : { to: peer }),
    });
    const card = children(result, "vCard")[0];
    if (!card) throw new Error("Invalid vCard response");
    return card;
  } catch (error) {
    if (error instanceof Error && error.message === "item-not-found") return create("vCard");
    throw error;
  }
}

export async function getProfile(iq: IQManager, account: string, peer?: string) {
  return decode(await readCard(iq, account, peer));
}

function replaceField(card: Element, tag: string, value: string) {
  const entry = field(card, tag) ?? card.appendChild(create(tag));
  if (!value && tag !== "ORG") {
    card.removeChild(entry);
    return;
  }
  const nested = tag === "ORG" ? "ORGNAME" : tag === "EMAIL" ? "USERID" : null;
  if (!nested) {
    entry.textContent = value;
    return;
  }
  if (!entry.children.length) entry.textContent = "";
  const child = children(entry, nested)[0] ?? entry.appendChild(create(nested));
  // Keep ORGUNIT and other siblings even when the organization name is cleared.
  child.textContent = value;
  if (!value && entry.children.length === 1) card.removeChild(entry);
}

export async function saveOwnProfile(iq: IQManager, account: string, original: UserProfile, draft: UserProfile) {
  // A vCard set replaces the full record. Preserve PHOTO, other addresses and extensions.
  const card = await readCard(iq, account);
  const latest = decode(card);
  let changed = false;
  for (const key of Object.keys(fields) as (keyof UserProfile)[]) {
    if (draft[key] === original[key]) continue;
    const value = draft[key].trim();
    if (latest[key] === value) continue;
    if (latest[key] !== original[key]) throw new Error("This field changed on another device. Reload the profile before saving.");
    replaceField(card, fields[key], value);
    changed = true;
  }
  if (changed) await iq.request({ type: "set", expectedFrom: account, payload: card });
  return decode(card);
}
