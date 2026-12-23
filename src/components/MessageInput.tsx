"use client";

import { type FormEvent, useState } from "react";

interface MessageInputProps {
  onSend: (to: string, body: string) => void;
  disabled?: boolean;
}

export default function MessageInput({
  onSend,
  disabled = false,
}: MessageInputProps) {
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!recipient.trim() || !message.trim() || disabled) return;

    onSend(`${recipient.trim()}@localhost`, message.trim());

    setMessage("");
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex w-full max-w-lg flex-col gap-3"
    >
      <div className="flex overflow-hidden rounded-lg border border-gray-300 focus-within:ring-2 focus-within:ring-blue-500 dark:border-neutral-700">
        <input
          type="text"
          placeholder="Recipient"
          aria-label="Recipient"
          value={recipient}
          onChange={(event) => setRecipient(event.target.value)}
          pattern="[^@\/\s]+"
          disabled={disabled}
          required
          className="min-w-0 flex-1 px-4 py-3 outline-none"
        />

        <span className="bg-gray-100 px-4 py-3 text-gray-500 dark:bg-neutral-800">
          @localhost
        </span>
      </div>

      <div className="flex gap-2">
        <input
          type="text"
          placeholder="Type a message..."
          aria-label="Message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          disabled={disabled}
          required
          className="min-w-0 flex-1 rounded-lg border border-gray-300 px-4 py-3 outline-none focus:ring-2 focus:ring-blue-500 dark:border-neutral-700"
        />

        <button
          type="submit"
          disabled={disabled || !recipient.trim() || !message.trim()}
          className="cursor-pointer rounded-lg bg-blue-600 px-6 py-3 font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Send
        </button>
      </div>
    </form>
  );
}
