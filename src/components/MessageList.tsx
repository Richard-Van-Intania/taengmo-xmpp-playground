/** biome-ignore-all lint/correctness/useExhaustiveDependencies: <> */
"use client";

import { type UIEvent, useLayoutEffect, useRef } from "react";

import type { ConversationMessage } from "@/xmpp";

interface MessageListProps {
  messages: ConversationMessage[];
  loadingHistory: boolean;
  hasMoreHistory: boolean;
  onLoadOlder: () => void;
}

interface ScrollAnchor {
  key: string;
  offset: number;
}

function getMessageKey(message: ConversationMessage) {
  return JSON.stringify([
    message.from,
    message.originId ?? message.id,
    message.archiveId,
  ]);
}

export default function MessageList({
  messages,
  loadingHistory,
  hasMoreHistory,
  onLoadOlder,
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const anchorRef = useRef<ScrollAnchor | null>(null);

  const nearBottomRef = useRef(true);

  const initializedRef = useRef(false);

  function rememberPosition(container: HTMLDivElement) {
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;

    nearBottomRef.current = distanceFromBottom < 80;

    const containerTop = container.getBoundingClientRect().top;

    const elements =
      container.querySelectorAll<HTMLElement>("[data-message-key]");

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

      const elements = Array.from(
        container.querySelectorAll<HTMLElement>("[data-message-key]"),
      );

      const element = elements.find(
        (item) => item.dataset.messageKey === anchor.key,
      );

      if (element) {
        const newOffset =
          element.getBoundingClientRect().top -
          container.getBoundingClientRect().top;

        container.scrollTop += newOffset - anchor.offset;
      }
    }

    rememberPosition(container);
  }, [messages]);

  return (
    <div className="flex w-full max-w-lg flex-col gap-2">
      <div className="flex h-6 items-center justify-center text-sm text-gray-500">
        {loadingHistory ? (
          <span>Loading history...</span>
        ) : hasMoreHistory ? (
          <button
            type="button"
            onClick={onLoadOlder}
            className="cursor-pointer text-blue-500 hover:underline"
          >
            Load older messages
          </button>
        ) : (
          <span>Beginning of conversation</span>
        )}
      </div>

      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex h-96 flex-col gap-3 overflow-y-auto rounded-xl border border-gray-200 p-4 [overflow-anchor:none] dark:border-neutral-700"
      >
        {!loadingHistory && messages.length === 0 && (
          <p className="m-auto text-sm text-gray-400">No messages yet</p>
        )}

        {messages.map((message) => (
          <div
            key={getMessageKey(message)}
            data-message-key={getMessageKey(message)}
            className={`flex shrink-0 flex-col gap-1 ${
              message.isMine ? "items-end" : "items-start"
            }`}
          >
            <span className="text-xs text-gray-500">
              {message.isMine ? "You" : message.from.split("/")[0]}
            </span>

            <div
              className={`max-w-[80%] rounded-2xl px-4 py-2 ${
                message.isMine
                  ? "rounded-br-sm bg-blue-600 text-white"
                  : "rounded-bl-sm bg-gray-100 text-gray-900 dark:bg-neutral-800 dark:text-white"
              }`}
            >
              <p className="wrap-anywhere whitespace-pre-wrap">
                {message.body}
              </p>
            </div>

            <div className="flex items-center gap-1 text-xs text-gray-400">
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
                <span
                  title="Delivered"
                  role="img"
                  aria-label="Delivered"
                  className="tracking-[-3px]"
                >
                  ✓✓
                </span>
              )}

              {message.isMine && message.deliveryStatus === "read" && (
                <span
                  title="Read"
                  role="img"
                  aria-label="Read"
                  className="tracking-[-3px] text-blue-500"
                >
                  ✓✓
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
