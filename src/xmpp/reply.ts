import { NS } from "./namespaces";

export interface MessageReply {
  id: string;
  to: string | null;
  fallbackText: string | null;
}

export interface ReplyTarget {
  id: string;
  to: string;
  body: string;
}

export interface ParsedReply {
  reply: MessageReply | null;
  body: string | null;
}

export function createReplyFallback(target: ReplyTarget): string {
  const quotedBody = target.body
    .split(/\r\n?|\n/)
    .map((line) => `> ${line}`)
    .join("\n");

  return `> ${target.to} wrote:\n${quotedBody}\n`;
}

export function appendReply(
  message: Element,
  target: ReplyTarget,
  fallbackText: string,
): void {
  // XEP-0461

  const reply = document.createElementNS(NS.REPLY, "reply");

  reply.setAttribute("to", target.to);
  reply.setAttribute("id", target.id);

  message.appendChild(reply);

  // XEP-0428

  const fallback = document.createElementNS(NS.FALLBACK, "fallback");

  fallback.setAttribute("for", NS.REPLY);

  const body = document.createElementNS(NS.FALLBACK, "body");

  body.setAttribute("start", "0");

  body.setAttribute("end", String(Array.from(fallbackText).length));

  fallback.appendChild(body);

  message.appendChild(fallback);
}

export function parseReply(root: Element, body: string | null): ParsedReply {
  const children = Array.from(root.children);

  const reply = children.find(
    (element) =>
      element.namespaceURI === NS.REPLY && element.localName === "reply",
  );

  const id = reply?.getAttribute("id");

  if (!reply || !id) {
    return {
      reply: null,
      body,
    };
  }

  const to = reply.getAttribute("to");

  const fallback = children.find(
    (element) =>
      element.namespaceURI === NS.FALLBACK &&
      element.localName === "fallback" &&
      element.getAttribute("for") === NS.REPLY,
  );

  let fallbackText: string | null = null;
  let actualBody = body;

  if (fallback && body !== null) {
    const range = Array.from(fallback.children).find(
      (element) =>
        element.namespaceURI === NS.FALLBACK && element.localName === "body",
    );

    const characters = Array.from(body);

    if (range || fallback.children.length === 0) {
      const startValue = range?.getAttribute("start");
      const endValue = range?.getAttribute("end");

      if (startValue == null && endValue == null) {
        fallbackText = body;
        actualBody = "";
      } else if (
        startValue != null &&
        endValue != null &&
        /^\d+$/.test(startValue) &&
        /^\d+$/.test(endValue)
      ) {
        const start = Number(startValue);
        const end = Number(endValue);

        if (start >= 0 && end >= start && end <= characters.length) {
          fallbackText = characters.slice(start, end).join("");

          actualBody = [
            ...characters.slice(0, start),
            ...characters.slice(end),
          ].join("");
        }
      }
    }
  }

  return {
    reply: {
      id,
      to,
      fallbackText,
    },
    body: actualBody,
  };
}
