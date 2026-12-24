"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";

import type { ChatState } from "@/xmpp";

interface MessageInputProps {
  onSend: (body: string) => void;
  onChatState: (state: ChatState) => void;
  disabled?: boolean;
}

export default function MessageInput({
  onSend,
  onChatState,
  disabled = false,
}: MessageInputProps) {
  const [message, setMessage] = useState("");

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isTypingRef = useRef(false);

  function clearTimer() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function stopTyping() {
    clearTimer();

    if (isTypingRef.current) {
      onChatState("paused");
      isTypingRef.current = false;
    }
  }

  function handleMessageChange(value: string) {
    setMessage(value);

    clearTimer();

    if (!value.trim()) {
      stopTyping();
      return;
    }

    if (!isTypingRef.current) {
      isTypingRef.current = true;
      onChatState("composing");
    }

    timerRef.current = setTimeout(stopTyping, 5000);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!message.trim() || disabled) return;

    clearTimer();

    isTypingRef.current = false;

    onSend(message.trim());

    setMessage("");
  }

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <form onSubmit={handleSubmit} className="flex w-full max-w-lg gap-2">
      <input
        type="text"
        placeholder="Type a message..."
        aria-label="Message"
        value={message}
        onChange={(event) => handleMessageChange(event.target.value)}
        disabled={disabled}
        required
        className="min-w-0 flex-1 rounded-lg border border-gray-300 px-4 py-3 outline-none focus:ring-2 focus:ring-blue-500 dark:border-neutral-700"
      />

      <button
        type="submit"
        disabled={disabled || !message.trim()}
        className="cursor-pointer rounded-lg bg-blue-600 px-6 py-3 font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Send
      </button>
    </form>
  );
}
