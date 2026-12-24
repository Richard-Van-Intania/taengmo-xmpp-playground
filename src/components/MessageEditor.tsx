"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";

interface MessageEditorProps {
  initialBody: string;
  onSave: (body: string) => void;
  onCancel: () => void;
}

export default function MessageEditor({
  initialBody,
  onSave,
  onCancel,
}: MessageEditorProps) {
  const [body, setBody] = useState(initialBody);

  const inputRef = useRef<HTMLTextAreaElement>(null);

  const canSave = body.trim().length > 0 && body.trim() !== initialBody;

  useEffect(() => {
    const input = inputRef.current;

    if (!input) return;

    input.focus();

    input.setSelectionRange(input.value.length, input.value.length);
  }, []);

  function handleSave() {
    if (!canSave) return;

    onSave(body.trim());
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Escape") {
      event.preventDefault();

      onCancel();

      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();

      handleSave();
    }
  }

  return (
    <div className="flex w-full max-w-[85%] flex-col gap-2">
      <textarea
        ref={inputRef}
        value={body}
        rows={3}
        aria-label="Edit message"
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={handleKeyDown}
        className="w-full resize-none rounded-xl border border-blue-400 bg-white px-4 py-3 text-gray-900 outline-none focus:ring-2 focus:ring-blue-500 dark:bg-neutral-900 dark:text-white"
      />

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-lg border border-gray-300 px-3 py-1.5 text-sm dark:border-neutral-700"
        >
          Cancel
        </button>

        <button
          type="button"
          disabled={!canSave}
          onClick={handleSave}
          className="cursor-pointer rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          Save
        </button>
      </div>
    </div>
  );
}
