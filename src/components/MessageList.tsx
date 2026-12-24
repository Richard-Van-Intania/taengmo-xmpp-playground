"use client";

import { useEffect, useRef } from "react";
import type { ConversationMessage } from "@/xmpp";

export interface UIMessage {
  id: string;
  from: string;
  to: string;
  body: string;
  timestamp: Date;
  isMine: boolean;
}

interface MessageListProps {
  messages: ConversationMessage[];
}

export default function MessageList({ messages }: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;

    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, []);

  return (
    <div
      ref={containerRef}
      className="flex h-96 w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-xl border border-gray-200 p-4 dark:border-neutral-700"
    >
      {messages.length === 0 && (
        <p className="m-auto text-sm text-gray-400">No messages yet</p>
      )}

      {messages.map((message) => (
        <div
          key={
            message.archiveId
              ? `archive:${message.archiveId}`
              : JSON.stringify([message.from, message.id])
          }
          className={`flex flex-col gap-1 ${
            message.isMine ? "items-end" : "items-start"
          }`}
        >
          <span className="text-xs text-gray-500">
            {message.isMine ? `To ${message.to}` : message.from.split("/")[0]}
          </span>

          <div
            className={`max-w-[80%] rounded-2xl px-4 py-2 ${
              message.isMine
                ? "rounded-br-sm bg-blue-600 text-white"
                : "rounded-bl-sm bg-gray-100 text-gray-900 dark:bg-neutral-800 dark:text-white"
            }`}
          >
            <p className="wrap-anywhere whitespace-pre-wrap">{message.body}</p>
          </div>

          <span className="text-xs text-gray-400">
            {message.timestamp.toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </div>
      ))}
    </div>
  );
}
