"use client";

import { useEffect, useRef, useState } from "react";

import { countReactions, getBareJid, type ReactionUpdate } from "@/xmpp";

const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "😡", "🙏", "🎉", "🔥", "🍉"];

interface MessageReactionsProps {
  users?: Map<string, ReactionUpdate>;
  myJid: string;
  onReact: (emoji: string) => void;
}

export default function MessageReactions({
  users,
  myJid,
  onReact,
}: MessageReactionsProps) {
  const [open, setOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  const counts = countReactions(users);

  const myReactions = users?.get(getBareJid(myJid))?.emojis ?? [];

  useEffect(() => {
    if (!open) return;

    function handleOutsideClick(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener("pointerdown", handleOutsideClick);

    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("pointerdown", handleOutsideClick);

      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  function handleSelect(emoji: string) {
    onReact(emoji);

    setOpen(false);
  }

  return (
    <div ref={containerRef} className="flex max-w-full flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        {Array.from(counts.entries()).map(([emoji, count]) => {
          const selected = myReactions.includes(emoji);

          const names = Array.from(users?.values() ?? [])
            .filter((user) => user.emojis.includes(emoji))
            .map((user) => user.from.split("@")[0])
            .join(", ");

          return (
            <button
              key={emoji}
              type="button"
              title={names}
              aria-pressed={selected}
              onClick={() => handleSelect(emoji)}
              className={`flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-sm transition-colors ${
                selected
                  ? "border-blue-400 bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300"
                  : "border-gray-200 bg-gray-50 dark:border-neutral-700 dark:bg-neutral-800"
              }`}
            >
              <span>{emoji}</span>

              <span className="text-xs font-medium">{count}</span>
            </button>
          );
        })}

        <button
          type="button"
          aria-label="Add reaction"
          aria-expanded={open}
          onClick={() => setOpen((previous) => !previous)}
          className="cursor-pointer rounded-full border border-gray-200 px-2 py-0.5 text-sm hover:bg-gray-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
        >
          ☺ +
        </button>
      </div>

      {open && (
        <div className="flex max-w-72 flex-wrap gap-1 rounded-2xl border border-gray-200 bg-white p-2 shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={`React with ${emoji}`}
              aria-pressed={myReactions.includes(emoji)}
              onClick={() => handleSelect(emoji)}
              className={`cursor-pointer rounded-lg p-1.5 text-xl transition-transform hover:scale-125 ${
                myReactions.includes(emoji)
                  ? "bg-blue-100 dark:bg-blue-900"
                  : "hover:bg-gray-100 dark:hover:bg-neutral-800"
              }`}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
