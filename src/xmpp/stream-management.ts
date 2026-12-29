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

export interface StreamManagementOptions {
  maxPending?: number;
  ackTimeout?: number;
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

  private readonly maxPending: number;

  private readonly ackTimeout: number;

  private ackTimer: ReturnType<typeof setTimeout> | null = null;

  private ackRetryTimer: ReturnType<typeof setTimeout> | null = null;

  public onAckTimeout?: () => void;

  public onQueueOverflow?: () => void;

  public debugIgnoreAcknowledgements = false;

  public onAcknowledged?: (stanzas: readonly PendingStanza[]) => void;

  constructor(
    private readonly sendRaw: (xml: string) => void,
    options: StreamManagementOptions = {},
  ) {
    this.maxPending = options.maxPending ?? 1000;
    this.ackTimeout = options.ackTimeout ?? 30000;

    if (!Number.isSafeInteger(this.maxPending) || this.maxPending < 1) {
      throw new Error("Invalid SM maxPending");
    }

    if (!Number.isFinite(this.ackTimeout) || this.ackTimeout <= 0) {
      throw new Error("Invalid SM ackTimeout");
    }
  }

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

  public handle(root: Element): boolean {
    if (root.namespaceURI !== NS.SM) {
      return false;
    }

    switch (root.localName) {
      case "enabled": {
        this.handleEnabled(root);
        break;
      }

      case "resumed": {
        this.handleResumed(root);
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
        if (process.env.NODE_ENV === "development" && this.debugIgnoreAcknowledgements) {
          console.warn("Debug: ignoring SM acknowledgement", root.getAttribute("h"));

          break;
        }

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
    const condition = Array.from(root.children).find((child) => child.namespaceURI === "urn:ietf:params:xml:ns:xmpp-stanzas" && child.localName !== "text")?.localName ?? "unknown";

    if (this.resumeRequest) {
      const request = this.resumeRequest;

      console.warn("SM resumption failed:", condition);

      // A failed response can include the server's
      // last acknowledgement.
      if (root.hasAttribute("h")) {
        request.previous.handleAcknowledgement(root, false);
      }

      clearTimeout(request.timer);

      this.resumeRequest = null;

      request.resolve(false);

      return;
    }

    if (this.enableRequest) {
      console.warn("SM enable failed:", condition);

      clearTimeout(this.enableRequest.timer);

      this.enableRequest.resolve(false);

      this.enableRequest = null;

      return;
    }

    throw new Error("Unexpected SM failure response");
  }

  public trackOutgoing(root: Element, xml: string): void {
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

    this.startAckWatchdog();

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

  private handleAcknowledgement(root: Element, updateWatchdog = true): void {
    const value = root.getAttribute("h");

    if (value === null || !/^\d+$/.test(value)) {
      throw new Error("Invalid SM acknowledgement");
    }

    const h = Number(value);

    if (!Number.isInteger(h) || h > 0xffffffff) {
      throw new Error("Invalid SM counter");
    }

    // XEP-0198 h wraps at 2^32. Compare the unsigned delta with the queue
    // length. A server ACK says nothing about whether the recipient read a chat.
    const count = (h - this.acknowledged) >>> 0;

    if (count > this.pending.length) {
      throw new Error("Server acknowledged more stanzas than we sent");
    }

    if (count === 0) return;

    const completed = this.pending.splice(0, count);

    this.acknowledged = h;

    if (updateWatchdog) {
      this.refreshAckWatchdog();
    }

    this.onAcknowledged?.(completed);

    console.log("SM acknowledged:", {
      h,
      completed: completed.length,
      pending: this.pending.length,
    });
  }

  reset(): void {
    this.clearAckTimers();
    if (this.resumeRequest) {
      clearTimeout(this.resumeRequest.timer);

      this.resumeRequest.reject(new Error("Connection closed during SM resumption"));

      this.resumeRequest = null;
    }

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

  private resumeRequest: {
    previous: StreamManagement;
    resolve: (resumed: boolean) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  public resume(previous: StreamManagement): Promise<boolean> {
    if (this._enabled || this.resumeRequest || this.enableRequest) {
      throw new Error("Stream Management negotiation already started");
    }

    if (!previous.resumable || !previous.sessionId) {
      return Promise.resolve(false);
    }

    const resume = document.createElementNS(NS.SM, "resume");

    resume.setAttribute("previd", previous.sessionId);

    resume.setAttribute("h", String(previous.received));

    const xml = new XMLSerializer().serializeToString(resume);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.resumeRequest = null;

        reject(new Error("Stream Management resume timeout"));
      }, 10000);

      this.resumeRequest = {
        previous,
        resolve,
        reject,
        timer,
      };

      try {
        console.log("Requesting SM resumption:", {
          received: previous.received,
          acknowledged: previous.acknowledged,
          pending: previous.pending.length,
        });

        this.sendRaw(xml);
      } catch (error) {
        clearTimeout(timer);

        this.resumeRequest = null;

        reject(error);
      }
    });
  }

  private handleResumed(root: Element): void {
    const request = this.resumeRequest;

    if (!request) {
      throw new Error("Unexpected SM resumed response");
    }

    const previous = request.previous;

    const previd = root.getAttribute("previd");

    if (previd !== previous.sessionId) {
      throw new Error("SM session ID mismatch");
    }

    // Validate the server's acknowledgement before
    // transferring the previous session.
    previous.handleAcknowledgement(root, false);

    // Restore previous session metadata.
    this.sessionId = previous.sessionId;
    this.max = previous.max;

    this._resumable = previous._resumable;

    // Restore counters.
    this.sent = previous.sent;
    this.received = previous.received;
    this.acknowledged = previous.acknowledged;

    // Copy the remaining unacknowledged queue.
    this.pending = [...previous.pending];

    this._enabled = true;

    clearTimeout(request.timer);

    this.resumeRequest = null;

    console.log("SM session resumed:", {
      sent: this.sent,
      received: this.received,
      acknowledged: this.acknowledged,
      pending: this.pending.length,
    });

    try {
      // Retransmit only stanzas the server has
      // not acknowledged.
      for (const stanza of this.pending) {
        // Replay keeps the original sequence number. The managed send path
        // would enqueue this stanza a second time.
        this.sendRaw(stanza.xml);
      }

      if (this.pending.length > 0) {
        this.requestAcknowledgement();

        this.startAckWatchdog();
      }

      request.resolve(true);
    } catch (error) {
      request.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  public assertCanSend(): void {
    if (!this._enabled) return;

    if (this.pending.length >= this.maxPending) {
      console.warn("SM pending queue limit reached:", {
        pending: this.pending.length,
        maxPending: this.maxPending,
      });

      this.onQueueOverflow?.();

      throw new Error("SM pending queue is full");
    }
  }

  private clearAckTimers(): void {
    if (this.ackTimer !== null) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }

    if (this.ackRetryTimer !== null) {
      clearTimeout(this.ackRetryTimer);
      this.ackRetryTimer = null;
    }
  }

  private startAckWatchdog(): void {
    if (!this._enabled) return;

    if (this.pending.length === 0) return;

    if (this.ackTimer !== null) return;

    this.ackRetryTimer = setTimeout(() => {
      this.ackRetryTimer = null;

      if (!this._enabled) return;

      if (this.pending.length === 0) return;

      console.warn("SM acknowledgement delayed:", {
        pending: this.pending.length,
      });

      try {
        this.requestAcknowledgement();
      } catch (error) {
        console.warn("SM acknowledgement request failed:", error);
      }
    }, this.ackTimeout / 2);

    this.ackTimer = setTimeout(() => {
      this.clearAckTimers();

      if (!this._enabled) return;

      if (this.pending.length === 0) return;

      console.warn("SM acknowledgement timeout:", {
        sent: this.sent,
        acknowledged: this.acknowledged,
        pending: this.pending.length,
      });

      this.onAckTimeout?.();
    }, this.ackTimeout);
  }

  private refreshAckWatchdog(): void {
    this.clearAckTimers();

    if (this.pending.length > 0) {
      this.startAckWatchdog();
    }
  }

  public suspend(): void {
    this.clearAckTimers();
  }
}

export function createManagedSocket(
  url: string,
  options: StreamManagementOptions = {},
): {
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
  }, options);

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

    const countable = isCountableStanza(root);

    // Validate before transmitting.
    if (countable) {
      sm.assertCanSend();
    }

    rawSend(data);

    if (countable) {
      sm.trackOutgoing(root, data);

      sm.requestAcknowledgement();
    }
  };

  return { socket, sm };
}
