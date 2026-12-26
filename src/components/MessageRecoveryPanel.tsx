"use client";

import type { RecoverableMessage } from "@/xmpp";

interface MessageRecoveryPanelProps {
  messages: RecoverableMessage[];
  disabled?: boolean;
  error?: string | null;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}

export default function MessageRecoveryPanel({ messages, disabled = false, error, onRetry, onDismiss }: MessageRecoveryPanelProps) {
  if (messages.length === 0) {
    return null;
  }

  return (
    <section className="w-full max-w-2xl rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950" aria-live="polite">
      <h2 className="font-semibold">Delivery confirmation unavailable</h2>

      <p className="mt-1 text-sm text-amber-800">These messages may already have been delivered. Retrying could create duplicates.</p>

      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-red-100 p-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="mt-4 flex flex-col gap-3">
        {messages.map((message) => {
          const retrying = message.status === "retrying";

          return (
            <article key={message.id} className="rounded-lg border border-amber-200 bg-white p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium">{message.to}</span>

                <span className={retrying ? "rounded-full bg-blue-100 px-2 py-1 text-xs text-blue-700" : "rounded-full bg-amber-100 px-2 py-1 text-xs text-amber-700"}>{retrying ? "Retrying..." : "Uncertain"}</span>
              </div>

              <p className="mt-3 line-clamp-3 wrap-anywhere whitespace-pre-wrap text-sm text-gray-800">{message.body}</p>

              <div className="mt-3 flex items-center justify-between text-xs text-gray-500">
                <span>{message.sentAt.toLocaleTimeString()}</span>

                <span>Attempts: {message.attempts}</span>
              </div>

              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => onDismiss(message.id)}
                  className="cursor-pointer rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Dismiss
                </button>

                <button
                  type="button"
                  disabled={disabled || retrying}
                  onClick={() => onRetry(message.id)}
                  className="cursor-pointer rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {retrying ? "Retrying..." : "Retry"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
