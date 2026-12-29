import type { IQManager } from "./iq";
import { type ChatMessage, parseMessage } from "./message";
import { NS } from "./namespaces";

export interface ArchivedMessage extends ChatMessage {
  archiveId: string;
  timestamp: Date;
}

export interface MAMQueryOptions {
  withJid: string;
  max?: number;
  before?: string;
}

export interface MAMResult {
  messages: ArchivedMessage[];
  first: string | null;
  last: string | null;
  count: number | null;
  complete: boolean;
}

export class MAMManager {
  private readonly iq: IQManager;

  private readonly bareJid: string;

  private readonly pending = new Map<
    string,
    {
      withJid: string;
      messages: ArchivedMessage[];
    }
  >();

  constructor(iq: IQManager, jid: string) {
    this.iq = iq;
    this.bareJid = jid.split("/")[0];
  }

  private createField(name: string, value: string, type?: string): Element {
    const field = document.createElementNS(NS.DATA_FORMS, "field");

    field.setAttribute("var", name);

    if (type) {
      field.setAttribute("type", type);
    }

    const content = document.createElementNS(NS.DATA_FORMS, "value");

    content.textContent = value;

    field.appendChild(content);

    return field;
  }

  async query({ withJid, max = 20, before = "" }: MAMQueryOptions): Promise<MAMResult> {
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new Error("Invalid MAM page size");
    }

    const queryId = crypto.randomUUID();

    const query = document.createElementNS(NS.MAM, "query");

    query.setAttribute("queryid", queryId);

    // XEP-0004: Data Forms

    const form = document.createElementNS(NS.DATA_FORMS, "x");

    form.setAttribute("type", "submit");

    form.appendChild(this.createField("FORM_TYPE", NS.MAM, "hidden"));

    form.appendChild(this.createField("with", withJid));

    query.appendChild(form);

    // XEP-0059: Result Set Management

    const set = document.createElementNS(NS.RSM, "set");

    const maxElement = document.createElementNS(NS.RSM, "max");

    maxElement.textContent = String(max);

    const beforeElement = document.createElementNS(NS.RSM, "before");

    beforeElement.textContent = before;

    set.appendChild(maxElement);
    set.appendChild(beforeElement);

    query.appendChild(set);

    // XEP-0313 uses queryid on streamed results and the IQ id on the final
    // response. The archive id is a third identifier, used for paging.
    // Register the collector before sending the request.

    const messages: ArchivedMessage[] = [];

    this.pending.set(queryId, {
      withJid,
      messages,
    });

    try {
      const response = await this.iq.request({
        type: "set",
        payload: query,
        expectedFrom: this.bareJid,
        timeout: 15000,
      });

      const fin = Array.from(response.children).find((element) => element.namespaceURI === NS.MAM && element.localName === "fin");

      if (!fin) {
        throw new Error("Invalid MAM response");
      }

      const rsm = fin.getElementsByTagNameNS(NS.RSM, "set")[0];

      const getValue = (name: string): string | null => {
        return rsm?.getElementsByTagNameNS(NS.RSM, name)[0]?.textContent ?? null;
      };

      const count = getValue("count");

      const complete = fin.getAttribute("complete");

      return {
        messages,
        first: getValue("first"),
        last: getValue("last"),
        count: count === null ? null : Number(count),
        complete: complete === "true" || complete === "1",
      };
    } finally {
      this.pending.delete(queryId);
    }
  }

  handleMessage(root: Element): boolean {
    const result = Array.from(root.children).find((element) => element.namespaceURI === NS.MAM && element.localName === "result");

    if (!result) return false;

    const from = root.getAttribute("from");

    // Only accept personal archive results.
    if (from !== null && from !== this.bareJid) {
      return true;
    }

    const queryId = result.getAttribute("queryid");
    const archiveId = result.getAttribute("id");

    if (!queryId || !archiveId) return true;

    const pending = this.pending.get(queryId);

    if (!pending) return true;

    const forwarded = Array.from(result.children).find((element) => element.namespaceURI === NS.FORWARD && element.localName === "forwarded");

    if (!forwarded) return true;

    const children = Array.from(forwarded.children);

    const delay = children.find((element) => element.namespaceURI === NS.DELAY && element.localName === "delay");

    const message = children.find((element) => element.namespaceURI === NS.CLIENT && element.localName === "message");

    const stamp = delay?.getAttribute("stamp");

    if (!message || !stamp) return true;

    const timestamp = new Date(stamp);

    if (Number.isNaN(timestamp.getTime())) return true;

    const parsed = parseMessage(message);

    console.log("MAM marker debug:", {
      id: parsed.id,
      from: parsed.from,
      markable: parsed.markable,
      hasMarkableXML: Array.from(message.children).some((child) => child.localName === "markable" && child.namespaceURI === NS.MARKERS),
      xml: new XMLSerializer().serializeToString(message),
    });

    const sender = parsed.from?.split("/")[0];
    const recipient = parsed.to?.split("/")[0];

    const matchesConversation = (sender === this.bareJid && recipient === pending.withJid) || (sender === pending.withJid && recipient === this.bareJid);

    if (!matchesConversation) return true;

    pending.messages.push({
      ...parsed,
      archiveId,
      timestamp,
    });

    return true;
  }

  clear(): void {
    this.pending.clear();
  }
}
