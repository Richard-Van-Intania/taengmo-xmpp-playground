import { useEffect, useRef, useState } from "react";
import type { MucSession } from "@/xmpp/muc";
import { mentions, type RoomLine } from "@/xmpp/room-history";
import type { Rooms } from "@/xmpp/rooms";
import type { UploadService } from "@/xmpp/upload";
import FileUpload from "./FileUpload";

export type Action = { kind: "edit" | "reply"; key: string };
const btn = "rounded border px-2 py-1 text-xs disabled:opacity-50 cursor-pointer";
function filename(url: string) {
  const tail = url.split("?")[0].split("/").pop() || "Attachment";
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}
export function MentionAlerts({ manager }: { manager: Rooms }) {
  const [enabled, setEnabled] = useState(manager.notify);
  const [error, setError] = useState("");
  async function toggle() {
    setError("");
    if (!enabled) {
      try {
        if (typeof Notification === "undefined" || (await Notification.requestPermission()) !== "granted") {
          setError("Desktop permission unavailable. Room badges still work.");
          return;
        }
      } catch {
        setError("Desktop notifications unavailable.");
        return;
      }
    }
    manager.notify = !enabled;
    setEnabled(!enabled);
  }
  return (
    <div className="space-x-2 text-sm">
      <button type="button" className={btn} onClick={() => void toggle()}>
        {enabled ? "Disable" : "Enable"} desktop alerts
      </button>
      {error}
    </div>
  );
}
export function RoomMessage({ line, session, start, run, quoted }: { line: RoomLine; session: MucSession; start: (a: Action) => void; run: (fn: () => void) => Promise<void>; quoted?: RoomLine }) {
  const s = session.snapshot();
  const [confirming, setConfirming] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const mine = session.mine(line);
  const readers = s.members.filter((m) => m.nick !== s.nick && line.roomId && s.readers.get((s.occupants && m.occupant) || m.jid || "") === line.roomId).map((m) => m.nick);
  const muted = s.members.find((m) => m.nick === s.nick)?.role === "visitor";
  const counts = new Map<string, number>();
  for (const emojis of line.votes?.values() ?? []) for (const e of emojis) counts.set(e, (counts.get(e) ?? 0) + 1);
  const selected = session.myVotes(line);
  const emojis = new Set(["👍", "❤️", "😂", "🎉", "🔥", "😮", ...counts.keys()]);
  const mention = mentions(line.body, s.nick);
  return (
    <article data-line={line.key} className={`space-y-1 rounded-lg p-2 ${mention ? "bg-amber-100 text-neutral-900" : "border-b"}`}>
      <strong>{line.nick || "Room"}</strong>{" "}
      <small>
        {new Date(line.time).toLocaleString()} {line.edited && !line.removed ? "· edited" : ""}
      </small>
      {!!readers.length && !line.removed && <small className="block">Read up to here by {readers.join(", ")}</small>}
      {line.removed ? (
        <p className="italic break-words">
          {line.moderation ? (
            <>
              Removed by {line.moderation.by || "a moderator"}
              {line.moderation.reason && <> — {line.moderation.reason}</>}
            </>
          ) : (
            "This message was unsent"
          )}
        </p>
      ) : (
        <>
          {line.reply && (
            <blockquote className="border-l-2 pl-2 text-sm opacity-75">
              {quoted ? (
                <>
                  {quoted.nick} · {quoted.removed ? "Message unsent" : quoted.body.slice(0, 180)}
                </>
              ) : (
                "Reply to a message outside loaded history"
              )}
            </blockquote>
          )}
          {line.body !== line.url && <p className="whitespace-pre-wrap break-words">{line.body}</p>}
          {line.url && (
            <a className="block break-all underline" href={line.url} target="_blank" rel="noopener noreferrer">
              📎 {filename(line.url)}
            </a>
          )}
          <div className="flex flex-wrap gap-1">
            {line.archiveId && line.nick && (
              <>
                <button type="button" className={btn} disabled={muted} onClick={() => start({ kind: "reply", key: line.key })}>
                  Reply
                </button>
                <details>
                  <summary className={btn}>React</summary>
                  <div className="flex flex-wrap">
                    {Array.from(emojis).map((e) => (
                      <button type="button" className={btn} disabled={muted} key={e} aria-pressed={selected.includes(e)} onClick={() => void run(() => session.react(line.key, e))}>
                        {e}
                      </button>
                    ))}
                  </div>
                </details>
              </>
            )}
            {Array.from(counts).map(([e, n]) => (
              <button type="button" className={btn + (selected.includes(e) ? " bg-blue-700 text-white" : "")} disabled={muted} key={e} onClick={() => void run(() => session.react(line.key, e))}>
                {e} {n}
              </button>
            ))}
            {mine && line.senderId && !line.url && line.nick === s.nick && (
              <button type="button" className={btn} disabled={muted} onClick={() => start({ kind: "edit", key: line.key })}>
                Edit
              </button>
            )}
            {session.canModerate(line) && (
              <button className={btn} type="button" disabled={waiting} onClick={() => setConfirming(true)}>
                Moderate message
              </button>
            )}
            {mine && session.canRetract(line) && (
              <button
                type="button"
                className={btn}
                disabled={muted}
                onClick={() => {
                  if (window.confirm("Request removal of this room message?")) void run(() => session.retract(line.key));
                }}
              >
                Unsend
              </button>
            )}
          </div>
        </>
      )}
      {confirming && session.canModerate(line) && (
        <form
          className="flex flex-wrap gap-2 rounded border p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (waiting) return;
            const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
            setWaiting(true);
            void run(async () => {
              await session.moderateMessage(line.key, reason);
              setConfirming(false);
            }).finally(() => setWaiting(false));
          }}
        >
          <p className="w-full">Remove this message from {line.nick}? The reason may be visible to everyone.</p>
          <input className="min-w-0 flex-1 rounded border p-2" name="reason" aria-label="Message removal reason" placeholder="Optional reason" maxLength={500} disabled={waiting} />
          <button type="submit" className={btn} disabled={waiting}>
            Confirm removal
          </button>
          <button type="button" className={btn} disabled={waiting} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </form>
      )}
    </article>
  );
}
export function RoomComposer({ session, action, cancel, service, run }: { session: MucSession; action: Action | null; cancel: () => void; service: UploadService | null; run: (fn: () => void) => Promise<void> }) {
  const s = session.snapshot();
  const target = s.lines.find((l) => l.key === action?.key);
  const editing = action?.kind === "edit";
  const muted = s.members.find((m) => m.nick === s.nick)?.role === "visitor";
  const input = useRef<HTMLInputElement>(null);
  const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(pause.current);
      session.typing(false);
    },
    [session],
  );
  function stopTyping() {
    clearTimeout(pause.current);
    session.typing(false);
  }
  return (
    <>
      {action && (
        <div className="flex items-center gap-2 text-sm">
          <span>
            {editing ? "Editing" : "Replying to"} {target?.nick} · {target?.removed ? "Message unsent" : target?.body.slice(0, 100)}
          </span>
          <button type="button" className={btn} onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const field = input.current;
          if (!field?.value.trim()) return;
          void run(() => {
            stopTyping();
            session.post(field.value, action ?? undefined);
            if (!editing) {
              session.draft = "";
              field.value = "";
            }
            cancel();
          });
        }}
      >
        <select
          aria-label="Mention participant"
          value=""
          className="max-w-32 rounded border p-1"
          onChange={(e) => {
            const field = input.current;
            if (!field || !e.target.value) return;
            field.value += `${field.value && !/\s$/.test(field.value) ? " " : ""}@${e.target.value} `;
            if (!editing) session.draft = field.value;
            field.focus();
          }}
        >
          <option value="">@ Mention</option>
          {s.members
            .filter((m) => m.nick !== s.nick)
            .map((m) => (
              <option value={m.nick} key={m.nick}>
                {m.nick}
              </option>
            ))}
        </select>
        <input
          ref={input}
          className="min-w-0 flex-1 rounded border px-3 py-2"
          name="body"
          aria-label="Room message"
          placeholder={`Message ${s.room}`}
          required
          onBlur={stopTyping}
          defaultValue={editing ? target?.body : session.draft}
          onChange={(e) => {
            if (!editing) session.draft = e.target.value;
            clearTimeout(pause.current);
            session.typing(!!e.target.value.trim());
            pause.current = setTimeout(stopTyping, 5000);
          }}
        />
        <button type="submit" disabled={muted || (!!action && (!target || target.removed))} className={btn}>
          {editing ? "Save edit" : "Send to room"}
        </button>
      </form>
      {service && <FileUpload service={service} disabled={muted || !!action} onUpload={(file, onProgress, signal) => session.shareFile({ file, onProgress, signal, service })} />}
    </>
  );
}
