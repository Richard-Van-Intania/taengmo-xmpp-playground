import { NS } from "./namespaces";

export interface PendingStanza {
  sequence: number;
  id: string | null;
  type: string;
  xml: string;
  sentAt: Date;
}

export interface StreamManagementInfo {
  enabled: boolean;
  resumable: boolean;
  sessionId: string | null;
  max: number | null;
  sent: number;
  received: number;
  acknowledged: number;
  pending: number;
}

export function isCountableStanza(root: Element): boolean {
  return root.namespaceURI === NS.CLIENT && ["message", "presence", "iq"].includes(root.localName);
}

export class StreamManagement {
  private _enabled = false;
  private _resumable = false;

  private sessionId: string | null = null;
  private max: number | null = null;

  private sent = 0;
  private received = 0;
  private acknowledged = 0;

  private pending: PendingStanza[] = [];

  private enableRequest: {
    resolve: (enabled: boolean) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(private readonly sendRaw: (xml: string) => void) {}

  get enabled(): boolean {
    return this._enabled;
  }

  get resumable(): boolean {
    return this._resumable;
  }

  get info(): StreamManagementInfo {
    return {
      enabled: this._enabled,
      resumable: this._resumable,
      sessionId: this.sessionId,
      max: this.max,
      sent: this.sent,
      received: this.received,
      acknowledged: this.acknowledged,
      pending: this.pending.length,
    };
  }

  get unacknowledged(): readonly PendingStanza[] {
    return [...this.pending];
  }

  enable(): Promise<boolean> {
    if (this._enabled || this.enableRequest) {
      throw new Error("Stream Management already requested");
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.enableRequest = null;

        reject(new Error("Stream Management enable timeout"));
      }, 10000);

      this.enableRequest = {
        resolve,
        reject,
        timer,
      };

      try {
        this.sendRaw(`<enable xmlns="${NS.SM}" resume="true"/>`);
      } catch (error) {
        clearTimeout(timer);
        this.enableRequest = null;
        reject(error);
      }
    });
  }

  handle(root: Element): boolean {
    if (root.namespaceURI !== NS.SM) {
      return false;
    }

    switch (root.localName) {
      case "enabled": {
        this.handleEnabled(root);
        break;
      }

      case "failed": {
        this.handleFailed(root);
        break;
      }

      case "r": {
        if (this._enabled) {
          this.sendAcknowledgement();
        }

        break;
      }

      case "a": {
        if (this._enabled) {
          this.handleAcknowledgement(root);
        }

        break;
      }
    }

    return true;
  }

  private handleEnabled(root: Element): void {
    if (!this.enableRequest) {
      throw new Error("Unexpected SM enabled response");
    }

    this._enabled = true;

    const resume = root.getAttribute("resume");

    this.sessionId = root.getAttribute("id");

    this._resumable = (resume === "true" || resume === "1") && Boolean(this.sessionId);

    const max = root.getAttribute("max");

    this.max = max !== null ? Number(max) : null;

    this.sent = 0;
    this.received = 0;
    this.acknowledged = 0;
    this.pending = [];

    clearTimeout(this.enableRequest.timer);

    this.enableRequest.resolve(true);
    this.enableRequest = null;

    console.log("SM enabled:", {
      resumable: this._resumable,
      max: this.max,
    });
  }

  private handleFailed(root: Element): void {
    console.warn("SM enable failed:", root.firstElementChild?.localName);

    if (this.enableRequest) {
      clearTimeout(this.enableRequest.timer);

      this.enableRequest.resolve(false);
      this.enableRequest = null;
    }
  }

  trackOutgoing(root: Element, xml: string): void {
    if (!this._enabled || !isCountableStanza(root)) {
      return;
    }

    this.sent = (this.sent + 1) >>> 0;

    this.pending.push({
      sequence: this.sent,
      id: root.getAttribute("id"),
      type: root.localName,
      xml,
      sentAt: new Date(),
    });

    console.log("SM outgoing:", {
      sequence: this.sent,
      type: root.localName,
      pending: this.pending.length,
    });
  }

  trackIncoming(root: Element): void {
    if (!this._enabled || !isCountableStanza(root)) {
      return;
    }

    this.received = (this.received + 1) >>> 0;
  }

  requestAcknowledgement(): void {
    if (!this._enabled) return;

    this.sendRaw(`<r xmlns="${NS.SM}"/>`);
  }

  private sendAcknowledgement(): void {
    this.sendRaw(`<a xmlns="${NS.SM}" h="${this.received}"/>`);

    console.log("SM acknowledgement sent:", this.received);
  }

  private handleAcknowledgement(root: Element): void {
    const value = root.getAttribute("h");

    if (value === null || !/^\d+$/.test(value)) {
      throw new Error("Invalid SM acknowledgement");
    }

    const h = Number(value);

    if (!Number.isInteger(h) || h > 0xffffffff) {
      throw new Error("Invalid SM counter");
    }

    const count = (h - this.acknowledged) >>> 0;

    if (count > this.pending.length) {
      throw new Error("Server acknowledged more stanzas than we sent");
    }

    const completed = this.pending.splice(0, count);

    this.acknowledged = h;

    console.log("SM acknowledged:", {
      h,
      completed: completed.length,
      pending: this.pending.length,
    });
  }

  reset(): void {
    if (this.enableRequest) {
      clearTimeout(this.enableRequest.timer);

      this.enableRequest.reject(new Error("Connection closed"));

      this.enableRequest = null;
    }

    this._enabled = false;
    this._resumable = false;

    this.sessionId = null;
    this.max = null;

    this.sent = 0;
    this.received = 0;
    this.acknowledged = 0;

    this.pending = [];
  }
}

export function createManagedSocket(url: string): {
  socket: WebSocket;
  sm: StreamManagement;
} {
  const socket = new WebSocket(url, "xmpp");

  const rawSend = socket.send.bind(socket);

  const sm = new StreamManagement((xml) => {
    if (socket.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket is not open");
    }

    rawSend(xml);
  });

  socket.send = (data) => {
    if (socket.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket is not open");
    }

    if (!sm.enabled || typeof data !== "string") {
      rawSend(data);
      return;
    }

    const root = new DOMParser().parseFromString(data, "application/xml").documentElement;

    if (root.localName === "parsererror") {
      throw new Error("Invalid outgoing XMPP XML");
    }

    rawSend(data);

    if (isCountableStanza(root)) {
      sm.trackOutgoing(root, data);

      // Request an acknowledgement for each stanza
      // while learning and debugging.
      sm.requestAcknowledgement();
    }
  };

  return { socket, sm };
}
