/** biome-ignore-all lint/correctness/useExhaustiveDependencies: <> */
"use client";

import { type UIEvent, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { type ConversationMessage, getBareJid, isTrustedUploadUrl, type ReactionState } from "@/xmpp";
import { Avatar } from "./Avatar";
import MessageAttachment from "./MessageAttachment";
import MessageEditor from "./MessageEditor";
import MessageReactions from "./MessageReactions";
import MessageSearch from "./MessageSearch";

interface MessageListProps {
  peer: string;
  messages: ConversationMessage[];
  loadingHistory: boolean;
  hasMoreHistory: boolean;
  onLoadOlder: () => Promise<string | null | undefined> | undefined;
  onDisplayed: (messageId: string) => boolean;
  onReply: (message: ConversationMessage) => void;

  myJid: string;
  reactions: ReactionState;

  onReact: (message: ConversationMessage, emoji: string) => void;

  editingId: string | null;

  editableMessageId: string | null;

  onEdit: (message: ConversationMessage) => void;

  onCancelEdit: () => void;

  onSaveEdit: (message: ConversationMessage, body: string) => void;

  onRetract: (message: ConversationMessage) => void;
}

interface ScrollAnchor {
  key: string;
  offset: number;
}

function getMessageKey(message: ConversationMessage) {
  return JSON.stringify([message.from, message.originId ?? message.id, message.archiveId]);
}

export default function MessageList({
  peer,
  messages,
  loadingHistory,
  hasMoreHistory,
  onLoadOlder,
  onDisplayed,
  onReply,
  myJid,
  reactions,
  onReact,

  editingId,
  editableMessageId,
  onEdit,
  onCancelEdit,
  onSaveEdit,
  onRetract,
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const anchorRef = useRef<ScrollAnchor | null>(null);

  const nearBottomRef = useRef(true);

  const initializedRef = useRef(false);

  const lastDisplayedRef = useRef<string | null>(null);

  const messageIndex = useMemo(() => {
    const index = new Map<string, ConversationMessage>();

    for (const message of messages) {
      if (message.replyTargetId) {
        const key = JSON.stringify([message.from, message.replyTargetId]);

        index.set(key, message);
      }
    }

    return index;
  }, [messages]);

  function getOriginalMessage(message: ConversationMessage): ConversationMessage | undefined {
    const reply = message.reply;

    if (!reply?.to) return undefined;

    const key = JSON.stringify([getBareJid(reply.to), reply.id]);

    return messageIndex.get(key);
  }

  function getFallbackText(message: ConversationMessage): string {
    const fallback = message.reply?.fallbackText;

    if (!fallback) {
      return "Original message unavailable";
    }

    return fallback
      .replace(/^> [^\n]+ wrote:\n/, "")
      .replace(/^> ?/gm, "")
      .trim();
  }

  function rememberPosition(container: HTMLDivElement) {
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;

    nearBottomRef.current = distanceFromBottom < 80;

    const containerTop = container.getBoundingClientRect().top;

    const elements = container.querySelectorAll<HTMLElement>("[data-message-key]");

    anchorRef.current = null;

    for (const element of elements) {
      const rect = element.getBoundingClientRect();

      if (rect.bottom > containerTop) {
        anchorRef.current = {
          key: element.dataset.messageKey ?? "",
          offset: rect.top - containerTop,
        };

        break;
      }
    }
  }

  function handleScroll(event: UIEvent<HTMLDivElement>) {
    const container = event.currentTarget;

    rememberPosition(container);

    if (container.scrollTop <= 50 && !loadingHistory && hasMoreHistory) {
      onLoadOlder();
    }
  }

  useLayoutEffect(() => {
    const container = containerRef.current;

    if (!container || messages.length === 0) return;

    if (!initializedRef.current) {
      container.scrollTop = container.scrollHeight;

      initializedRef.current = true;

      rememberPosition(container);

      return;
    }

    if (nearBottomRef.current) {
      container.scrollTop = container.scrollHeight;
    } else if (anchorRef.current) {
      const anchor = anchorRef.current;

      const elements = Array.from(container.querySelectorAll<HTMLElement>("[data-message-key]"));

      const element = elements.find((item) => item.dataset.messageKey === anchor.key);

      if (element) {
        const newOffset = element.getBoundingClientRect().top - container.getBoundingClientRect().top;

        container.scrollTop += newOffset - anchor.offset;
      }
    }

    rememberPosition(container);
  }, [messages, reactions]);

  useEffect(() => {
    const container = containerRef.current;

    if (!container) return;

    const visibleIds = new Set<string>();

    function checkDisplayed() {
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        return;
      }

      console.table(
        messages.slice(-5).map((message) => ({
          id: message.id,
          protocolId: message.protocolId,
          archiveId: message.archiveId,
          isMine: message.isMine,
          markable: message.markable,
          visible: visibleIds.has(message.id),
        })),
      );

      const previousIndex = messages.findIndex((message) => !message.isMine && message.id === lastDisplayedRef.current);

      for (let index = messages.length - 1; index > previousIndex; index--) {
        const message = messages[index];

        if (message.isMine || !message.markable || !visibleIds.has(message.id)) {
          continue;
        }

        if (!message.protocolId) continue;

        if (onDisplayed(message.protocolId)) {
          lastDisplayedRef.current = message.id;
        }

        break;
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const element = entry.target as HTMLElement;

          const id = element.dataset.displayId;

          if (!id) continue;

          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            visibleIds.add(id);
          } else {
            visibleIds.delete(id);
          }
        }

        checkDisplayed();
      },
      {
        root: null,
        threshold: [0, 0.5],
      },
    );

    console.log("Display observer initialized:", {
      messages: messages.length,
      markable: messages.filter((message) => !message.isMine && message.markable).length,
    });

    const elements = container.querySelectorAll<HTMLElement>("[data-display-id]");

    elements.forEach((element) => {
      observer.observe(element);
    });

    window.addEventListener("focus", checkDisplayed);

    document.addEventListener("visibilitychange", checkDisplayed);

    return () => {
      observer.disconnect();

      window.removeEventListener("focus", checkDisplayed);

      document.removeEventListener("visibilitychange", checkDisplayed);
    };
  }, [messages, onDisplayed]);

  function renderReply(message: ConversationMessage) {
    if (!message.reply) return null;

    const original = getOriginalMessage(message);

    const author = original ? (original.isMine ? "You" : original.from.split("@")[0]) : "Quoted message";

    const text = original?.body ?? getFallbackText(message);

    return (
      <div className={`mb-2 rounded-lg border-l-4 px-3 py-2 ${message.isMine ? "border-blue-200 bg-blue-800/50" : "border-blue-500 bg-black/5 dark:bg-white/10"}`}>
        <p className={`mb-1 text-xs font-semibold ${message.isMine ? "text-blue-100" : "text-blue-600 dark:text-blue-400"}`}>↪ {author}</p>

        <p className="line-clamp-2 wrap-anywhere text-sm opacity-80">{text}</p>
      </div>
    );
  }

  return (
    <div className="flex w-full max-w-5xl flex-col gap-2">
      {peer && (
        <MessageSearch
          scope={peer}
          container={containerRef}
          loading={loadingHistory}
          more={hasMoreHistory}
          load={onLoadOlder}
          entries={messages.filter((m) => !m.retractedAt).map((m) => ({ key: getMessageKey(m), sender: m.from, time: m.timestamp.getTime(), text: m.body, file: isTrustedUploadUrl(m.body) ? m.body : undefined }))}
        />
      )}
      <div className="flex h-6 items-center justify-center text-sm text-gray-500">
        {loadingHistory ? (
          <span>Loading history...</span>
        ) : hasMoreHistory ? (
          <button type="button" onClick={onLoadOlder} className="cursor-pointer text-blue-500 hover:underline">
            Load older messages
          </button>
        ) : (
          <span>Beginning of conversation</span>
        )}
      </div>

      <div ref={containerRef} onScroll={handleScroll} className="flex h-96 flex-col gap-3 overflow-y-auto rounded-xl border border-gray-200 p-4 [overflow-anchor:none] dark:border-neutral-700">
        {!loadingHistory && messages.length === 0 && <p className="m-auto text-sm text-gray-400">No messages yet</p>}

        {messages.map((message) =>
          message.retractedAt ? (
            <div key={message.id} className={`flex w-full ${message.isMine ? "justify-end" : "justify-start"}`}>
              <div className="max-w-[75%] rounded-2xl border border-gray-200 bg-gray-100 px-4 py-3">
                <p className="text-sm italic text-gray-500">{message.isMine ? "You unsent a message" : "This message was unsent"}</p>

                <div className="mt-1 text-right text-xs text-gray-400">
                  {message.timestamp.toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div
              key={getMessageKey(message)}
              data-message-key={getMessageKey(message)}
              data-display-id={!message.isMine && message.markable ? message.id : undefined}
              className={`flex shrink-0 flex-col gap-1 ${message.isMine ? "items-end" : "items-start"}`}
            >
              <span className="flex items-center gap-2 text-xs text-gray-500">
                <Avatar jid={message.isMine ? myJid : message.from} />
                {message.isMine ? "You" : message.from.split("/")[0]}
              </span>

              <div className={`max-w-[90%] rounded-2xl px-4 py-2 ${message.isMine ? "rounded-br-sm bg-blue-600 text-white" : "rounded-bl-sm bg-gray-100 text-gray-900 dark:bg-neutral-800 dark:text-white"}`}>
                {message.isMine && message.protocolId !== null && editingId === message.protocolId ? (
                  <MessageEditor key={message.protocolId} initialBody={message.body} onSave={(body) => onSaveEdit(message, body)} onCancel={onCancelEdit} />
                ) : (
                  <div className={`max-w-[90%] rounded-2xl px-4 py-2 ${message.isMine ? "rounded-br-sm bg-blue-600 text-white" : "rounded-bl-sm bg-gray-100 text-gray-900 dark:bg-neutral-800 dark:text-white"}`}>
                    {renderReply(message)}

                    {isTrustedUploadUrl(message.body) ? <MessageAttachment key={message.body} url={message.body} isMine={message.isMine} /> : <p className="">{message.body}</p>}
                  </div>
                )}
              </div>

              {message.replyTargetId && <MessageReactions myJid={myJid} users={reactions.get(message.replyTargetId)} onReact={(emoji) => onReact(message, emoji)} />}

              <div className="flex items-center gap-1 text-xs text-gray-400">
                {message.editedAt && (
                  <span title={`Edited ${message.editedAt.toLocaleString()}`} className="italic text-gray-400">
                    edited
                  </span>
                )}

                <span>
                  {message.timestamp.toLocaleString([], {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>

                {message.isMine && message.deliveryStatus === "sent" && (
                  <span title="Sent" role="img" aria-label="Sent">
                    ✓
                  </span>
                )}

                {message.isMine && message.deliveryStatus === "delivered" && (
                  <span title="Delivered" role="img" aria-label="Delivered" className="tracking-[-3px]">
                    ✓✓
                  </span>
                )}

                {message.isMine && message.deliveryStatus === "read" && (
                  <span title="Displayed" role="img" aria-label="Displayed" className="tracking-[-3px] text-blue-500">
                    ✓✓
                  </span>
                )}

                <button type="button" onClick={() => onReply(message)} disabled={!message.replyTargetId} className="ml-2 cursor-pointer text-xs font-medium hover:text-blue-500 disabled:opacity-40">
                  ↩ Reply
                </button>

                {message.isMine && message.protocolId !== null && message.protocolId === editableMessageId && editingId === null && !isTrustedUploadUrl(message.body) && (
                  <button type="button" onClick={() => onEdit(message)} className="ml-2 cursor-pointer text-xs font-medium hover:text-blue-500">
                    Edit
                  </button>
                )}

                {message.isMine && message.protocolId && !message.retractedAt && (
                  <button type="button" onClick={() => onRetract(message)} className="cursor-pointer text-xs text-red-500 hover:text-red-700 hover:underline">
                    Unsend
                  </button>
                )}
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  );
}
