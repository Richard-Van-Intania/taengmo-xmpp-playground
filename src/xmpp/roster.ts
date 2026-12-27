import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export type RosterSubscription = "none" | "to" | "from" | "both";

export interface RosterItem {
  jid: string;
  name: string | null;
  subscription: RosterSubscription;
  groups: string[];
  pendingSubscription: boolean;
  approved: boolean;
}

export interface SaveRosterItemOptions {
  jid: string;
  name?: string;
  groups?: string[];
}

export type RosterPush =
  | {
      action: "upsert";
      item: RosterItem;
    }
  | {
      action: "remove";
      jid: string;
    };

function parseRosterItem(element: Element): RosterItem {
  const jid = element.getAttribute("jid");

  if (!jid) {
    throw new Error("Roster item missing JID");
  }

  const subscription = element.getAttribute("subscription") ?? "none";

  if (subscription !== "none" && subscription !== "to" && subscription !== "from" && subscription !== "both") {
    throw new Error("Invalid roster subscription");
  }

  const groups = Array.from(element.children)
    .filter((child) => child.namespaceURI === NS.ROSTER && child.localName === "group")
    .map((child) => child.textContent ?? "");

  return {
    jid,
    name: element.getAttribute("name"),
    subscription,
    groups,
    pendingSubscription: element.getAttribute("ask") === "subscribe",
    approved: element.getAttribute("approved") === "true" || element.getAttribute("approved") === "1",
  };
}

// RFC 6121 — Retrieve roster

export async function requestRoster(iq: IQManager, myJid: string): Promise<RosterItem[]> {
  const query = document.createElementNS(NS.ROSTER, "query");

  const result = await iq.request({
    type: "get",
    payload: query,
    expectedFrom: myJid.split("/")[0],
  });

  const roster = Array.from(result.children).find((child) => child.namespaceURI === NS.ROSTER && child.localName === "query");

  if (!roster) {
    throw new Error("Invalid roster response");
  }

  return Array.from(roster.children)
    .filter((child) => child.namespaceURI === NS.ROSTER && child.localName === "item")
    .map(parseRosterItem);
}

// Add or update a contact

export async function saveRosterItem(iq: IQManager, myJid: string, options: SaveRosterItemOptions): Promise<void> {
  const jid = options.jid.trim();

  if (!/^[^@\s/]+@[^@\s/]+$/.test(jid)) {
    throw new Error("Invalid contact JID");
  }

  if (jid === myJid.split("/")[0]) {
    throw new Error("Cannot add yourself");
  }

  const query = document.createElementNS(NS.ROSTER, "query");

  const item = document.createElementNS(NS.ROSTER, "item");

  item.setAttribute("jid", jid);

  const name = options.name?.trim();

  if (name) {
    item.setAttribute("name", name);
  }

  const groups = new Set((options.groups ?? []).map((group) => group.trim()).filter(Boolean));

  for (const group of groups) {
    const element = document.createElementNS(NS.ROSTER, "group");

    element.textContent = group;

    item.appendChild(element);
  }

  query.appendChild(item);

  await iq.request({
    type: "set",
    payload: query,
    expectedFrom: myJid.split("/")[0],
  });
}

// Remove contact

export async function removeRosterItem(iq: IQManager, myJid: string, jid: string): Promise<void> {
  const query = document.createElementNS(NS.ROSTER, "query");

  const item = document.createElementNS(NS.ROSTER, "item");

  item.setAttribute("jid", jid);
  item.setAttribute("subscription", "remove");

  query.appendChild(item);

  await iq.request({
    type: "set",
    payload: query,
    expectedFrom: myJid.split("/")[0],
  });
}

// Server-initiated roster updates

export function parseRosterPush(root: Element, myJid: string): RosterPush | null {
  if (root.localName !== "iq" || root.namespaceURI !== NS.CLIENT || root.getAttribute("type") !== "set" || !root.getAttribute("id")) {
    return null;
  }

  const query = Array.from(root.children).find((child) => child.namespaceURI === NS.ROSTER && child.localName === "query");

  if (!query) return null;

  const from = root.getAttribute("from");
  const myBareJid = myJid.split("/")[0];

  if (from !== null && from !== myBareJid) {
    console.warn("Rejected unauthorized roster push", from);
    return null;
  }

  if (root.children.length !== 1 || query.children.length !== 1) {
    return null;
  }

  const item = query.children[0];

  if (item.localName !== "item" || item.namespaceURI !== NS.ROSTER) {
    return null;
  }

  const jid = item.getAttribute("jid");

  if (!jid) return null;

  if (item.getAttribute("subscription") === "remove") {
    return {
      action: "remove",
      jid,
    };
  }

  try {
    return {
      action: "upsert",
      item: parseRosterItem(item),
    };
  } catch {
    return null;
  }
}

// Acknowledge roster push

export function acknowledgeRosterPush(socket: WebSocket, root: Element): void {
  const id = root.getAttribute("id");

  if (!id) return;

  const result = document.createElementNS(NS.CLIENT, "iq");

  result.setAttribute("type", "result");
  result.setAttribute("id", id);

  const from = root.getAttribute("from");

  if (from) {
    result.setAttribute("to", from);
  }

  socket.send(new XMLSerializer().serializeToString(result));
}
