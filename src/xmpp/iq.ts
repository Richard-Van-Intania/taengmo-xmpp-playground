import { NS } from "./namespaces";

export interface IQRequest {
  type: "get" | "set";
  to?: string;
  payload: Element;
  timeout?: number;
  expectedFrom?: string;
}

interface PendingIQ {
  resolve: (response: Element) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  to?: string;
  expectedFrom?: string;
}

export class IQManager {
  private readonly socket: WebSocket;

  private readonly domain: string;

  private readonly pending = new Map<string, PendingIQ>();

  constructor(socket: WebSocket, domain: string) {
    this.socket = socket;
    this.domain = domain;
  }

  request({ type, to, payload, timeout = 10000, expectedFrom }: IQRequest): Promise<Element> {
    return new Promise((resolve, reject) => {
      if (this.socket.readyState !== WebSocket.OPEN) {
        reject(new Error("WebSocket is not connected"));
        return;
      }

      const id = crypto.randomUUID();

      const iq = document.createElementNS(NS.CLIENT, "iq");

      iq.setAttribute("type", type);
      iq.setAttribute("id", id);

      if (to) {
        iq.setAttribute("to", to);
      }

      iq.appendChild(payload);

      const xml = new XMLSerializer().serializeToString(iq);

      const timer = setTimeout(() => {
        this.pending.delete(id);

        reject(new IQTimeoutError(id));
      }, timeout);

      this.pending.set(id, {
        resolve,
        reject,
        timer,
        to,
        expectedFrom,
      });

      try {
        this.socket.send(xml);
      } catch (error) {
        clearTimeout(timer);

        this.pending.delete(id);

        reject(error);
      }
    });
  }

  handleResponse(root: Element): boolean {
    if (root.localName !== "iq" || root.namespaceURI !== NS.CLIENT) {
      return false;
    }

    const id = root.getAttribute("id");
    const type = root.getAttribute("type");
    const from = root.getAttribute("from");

    if (!id || (type !== "result" && type !== "error")) {
      return false;
    }

    const pending = this.pending.get(id);

    if (!pending) {
      return false;
    }

    // An IQ id correlates a response but does not authenticate its sender.
    // Keep address checks specific to the target (account, server or service).
    // Validate the expected sender.
    if (pending.expectedFrom) {
      if (from !== null && from !== pending.expectedFrom) {
        return false;
      }
    } else if (pending.to) {
      if (from !== pending.to) {
        return false;
      }
    } else if (from !== null && from !== this.domain) {
      return false;
    }

    clearTimeout(pending.timer);

    this.pending.delete(id);

    if (type === "error") {
      const error = Array.from(root.children).find((element) => element.localName === "error");

      const condition = Array.from(error?.children ?? []).find((element) => element.namespaceURI === "urn:ietf:params:xml:ns:xmpp-stanzas" && element.localName !== "text");

      pending.reject(new Error(condition?.localName ?? "IQ request failed"));

      return true;
    }

    pending.resolve(root);

    return true;
  }

  clear(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);

      pending.reject(new Error("WebSocket disconnected"));
    }

    this.pending.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}

export class IQTimeoutError extends Error {
  constructor(id: string) {
    super(`IQ request timed out: ${id}`);

    this.name = "IQTimeoutError";
  }
}
