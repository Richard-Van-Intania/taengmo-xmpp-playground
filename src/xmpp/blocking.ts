import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export type BlockingAction = "block" | "unblock" | "unblock-all";

export interface BlockingPush {
  action: BlockingAction;
  jids: string[];
}

function createBlockingPayload(name: "blocklist" | "block" | "unblock", jids: string[] = []): Element {
  const root = document.createElementNS(NS.BLOCKING, name);

  for (const jid of jids) {
    const item = document.createElementNS(NS.BLOCKING, "item");

    item.setAttribute("jid", jid);

    root.appendChild(item);
  }

  return root;
}

function readBlockingItems(root: Element): string[] {
  const jids = new Set<string>();

  for (const child of Array.from(root.children)) {
    if (child.namespaceURI !== NS.BLOCKING || child.localName !== "item") {
      throw new Error("Invalid blocklist item");
    }

    const jid = child.getAttribute("jid");

    if (!jid?.trim()) {
      throw new Error("Missing blocked JID");
    }

    jids.add(jid);
  }

  return Array.from(jids);
}

function validateUserJids(jids: string[]): string[] {
  const unique = Array.from(new Set(jids.map((jid) => jid.trim())));

  if (unique.length === 0) {
    throw new Error("At least one JID is required");
  }

  for (const jid of unique) {
    if (!/^[^@\s/]+@[^@\s/]+$/.test(jid)) {
      throw new Error(`Invalid bare user JID: ${jid}`);
    }
  }

  return unique;
}

export async function getBlocklist(iq: IQManager, myBareJid: string): Promise<Set<string>> {
  const result = await iq.request({
    type: "get",
    expectedFrom: myBareJid,
    payload: createBlockingPayload("blocklist"),
  });

  const blocklist = Array.from(result.children).find((child) => child.namespaceURI === NS.BLOCKING && child.localName === "blocklist");

  if (!blocklist) {
    throw new Error("Invalid blocklist response");
  }

  return new Set(readBlockingItems(blocklist));
}

export async function blockUsers(iq: IQManager, myBareJid: string, jids: string[]): Promise<void> {
  const users = validateUserJids(jids);

  if (users.includes(myBareJid)) {
    throw new Error("You cannot block yourself");
  }

  await iq.request({
    type: "set",
    expectedFrom: myBareJid,
    payload: createBlockingPayload("block", users),
  });
}

export async function unblockUsers(iq: IQManager, myBareJid: string, jids: string[]): Promise<void> {
  if (jids.length === 0 || jids.some((jid) => !jid.trim())) {
    throw new Error("At least one JID is required");
  }

  await iq.request({
    type: "set",
    expectedFrom: myBareJid,
    payload: createBlockingPayload("unblock", Array.from(new Set(jids))),
  });
}

export async function unblockAllUsers(iq: IQManager, myBareJid: string): Promise<void> {
  await iq.request({
    type: "set",
    expectedFrom: myBareJid,
    payload: createBlockingPayload("unblock"),
  });
}

export function parseBlockingPush(root: Element): BlockingPush | null {
  if (root.namespaceURI !== NS.CLIENT || root.localName !== "iq" || root.getAttribute("type") !== "set" || !root.getAttribute("id")) {
    return null;
  }

  const children = Array.from(root.children);

  if (children.length !== 1) return null;

  const payload = children[0];

  if (payload.namespaceURI !== NS.BLOCKING) {
    return null;
  }

  if (payload.localName !== "block" && payload.localName !== "unblock") {
    return null;
  }

  let jids: string[];

  try {
    jids = readBlockingItems(payload);
  } catch {
    return null;
  }

  if (payload.localName === "block") {
    if (jids.length === 0) return null;

    return {
      action: "block",
      jids,
    };
  }

  return {
    action: jids.length === 0 ? "unblock-all" : "unblock",
    jids,
  };
}

export function applyBlockingPush(previous: ReadonlySet<string>, push: BlockingPush): Set<string> {
  const next = new Set(previous);

  switch (push.action) {
    case "block": {
      for (const jid of push.jids) {
        next.add(jid);
      }

      break;
    }

    case "unblock": {
      for (const jid of push.jids) {
        next.delete(jid);
      }

      break;
    }

    case "unblock-all": {
      next.clear();
      break;
    }
  }

  return next;
}

export function acknowledgeBlockingPush(socket: WebSocket, request: Element): void {
  const id = request.getAttribute("id");

  if (!id) return;

  const doc = document.implementation.createDocument(NS.CLIENT, "iq");

  const result = doc.documentElement;

  result.setAttribute("type", "result");
  result.setAttribute("id", id);

  const from = request.getAttribute("from");

  if (from) {
    result.setAttribute("to", from);
  }

  socket.send(new XMLSerializer().serializeToString(result));
}
