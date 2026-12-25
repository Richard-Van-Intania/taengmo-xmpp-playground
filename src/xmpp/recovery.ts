import { NS } from "./namespaces";
import type { PendingStanza } from "./stream-management";

export type RecoveryStatus = "uncertain" | "retrying";

export interface RecoverableMessage {
  id: string;
  originId: string | null;
  from: string;
  to: string;
  body: string;
  xml: string;
  sentAt: Date;
  recoveredAt: Date;
  status: RecoveryStatus;
  attempts: number;
}

export type RecoveryReason = "resume-failed" | "session-expired" | "sm-unavailable" | "reconnect-exhausted";

export interface RecoveryEvent {
  reason: RecoveryReason;
  messages: RecoverableMessage[];
}

export class MessageRecoveryQueue {
  private messages = new Map<string, RecoverableMessage>();

  public get size(): number {
    return this.messages.size;
  }

  public get all(): RecoverableMessage[] {
    return Array.from(this.messages.values()).sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
  }

  public get(id: string): RecoverableMessage | undefined {
    return this.messages.get(id);
  }

  public has(id: string): boolean {
    return this.messages.has(id);
  }

  public remove(id: string): boolean {
    return this.messages.delete(id);
  }

  public clear(): void {
    this.messages.clear();
  }

  public getByRecipient(jid: string): RecoverableMessage[] {
    const bareJid = jid.split("/")[0];

    return this.all.filter((message) => message.to === bareJid);
  }

  public capture(pending: readonly PendingStanza[], myJid: string): RecoverableMessage[] {
    const recovered: RecoverableMessage[] = [];

    for (const stanza of pending) {
      const message = this.parseStanza(stanza, myJid);

      if (!message) continue;

      if (this.messages.has(message.id)) {
        continue;
      }

      this.messages.set(message.id, message);

      recovered.push(message);
    }

    return recovered;
  }

  private parseStanza(stanza: PendingStanza, myJid: string): RecoverableMessage | null {
    if (stanza.type !== "message") {
      return null;
    }

    const doc = new DOMParser().parseFromString(stanza.xml, "application/xml");

    const root = doc.documentElement;

    if (root.localName !== "message" || root.namespaceURI !== NS.CLIENT) {
      return null;
    }

    if (root.getAttribute("type") !== "chat") {
      return null;
    }

    const id = root.getAttribute("id");

    const to = root.getAttribute("to");

    if (!id || !to) {
      return null;
    }

    const children = Array.from(root.children);

    const body = children.find((child) => child.localName === "body" && child.namespaceURI === NS.CLIENT)?.textContent;

    if (!body?.trim()) {
      return null;
    }

    // Corrections require separate recovery rules.
    const isCorrection = children.some((child) => child.namespaceURI === NS.CORRECT && child.localName === "replace");

    if (isCorrection) {
      return null;
    }

    // Reactions require separate recovery rules.
    const isReaction = children.some((child) => child.namespaceURI === NS.REACTIONS && child.localName === "reactions");

    if (isReaction) {
      return null;
    }

    const originId = children.find((child) => child.namespaceURI === NS.SID && child.localName === "origin-id")?.getAttribute("id") ?? null;

    return {
      id,
      originId,
      from: myJid.split("/")[0],
      to: to.split("/")[0],
      body,
      xml: stanza.xml,
      sentAt: stanza.sentAt,
      recoveredAt: new Date(),
      status: "uncertain",
      attempts: 0,
    };
  }
}
