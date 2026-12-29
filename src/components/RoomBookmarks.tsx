import { useState, useSyncExternalStore } from "react";
import type { Bookmark } from "@/xmpp/bookmarks";
import type { MucSession } from "@/xmpp/muc";
import type { Rooms } from "@/xmpp/rooms";

const button = "rounded border px-3 py-1 text-sm cursor-pointer disabled:opacity-50";
const input = "min-w-0 rounded border px-2 py-1";
export default function RoomBookmarks({ manager, session, username, select }: { manager: Rooms; session: MucSession; username: string; select: (room: string, nick: string) => void }) {
  const store = manager.bookmarks;
  const b = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const s = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const [draft, setDraft] = useState<Bookmark | null>(null);
  const [error, setError] = useState("");
  const busy = b.loading || b.saving;
  async function change(room: string, value?: Bookmark) {
    setError("");
    try {
      await store.write(room, value);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bookmark update failed");
    }
  }
  return (
    <section className="space-y-2 rounded border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Room bookmarks ({b.items.length})</h3>
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => {
            setError("");
            void store.refresh();
          }}
        >
          {busy ? "Syncing…" : "Refresh bookmarks"}
        </button>
        {s.phase === "joined" && !b.items.some((i) => i.room === s.room) && (
          <button type="button" className={button} disabled={busy || !b.ready} onClick={() => setDraft({ room: s.room, name: s.room.split("@")[0], nick: s.nick, autojoin: false })}>
            Bookmark room
          </button>
        )}
      </div>
      {(error || b.error) && (
        <p role="alert" className="text-red-500">
          {error || b.error}
        </p>
      )}
      <p className="text-sm opacity-75">All rooms marked Autojoin on this service open at login. Passwords must be entered manually.</p>
      {s.phase === "confirming" && (
        <div role="alert" className="space-y-2 rounded border p-3">
          <strong>Set up {s.room}?</strong>
          <p>The server reported a new room (201). Continuing uses server defaults. Previous membership and privacy settings may be different.</p>
          <button type="button" className={button} onClick={() => session.confirmBookmarkCreation(true)}>
            Create and join
          </button>
          <button type="button" className={button} onClick={() => session.confirmBookmarkCreation(false)}>
            Cancel
          </button>
        </div>
      )}
      {b.items.map((item) => (
        <div key={item.room} className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 break-all">
            <strong>{item.name || item.room}</strong>
            <p className="text-sm">
              {item.room} · {item.nick || username}
              {item.autojoin ? " · Autojoin" : ""}
            </p>
          </div>
          {s.room === item.room && (s.phase === "joining" || s.phase === "configuring") && <span role="status">Joining…</span>}
          {s.room === item.room && s.phase === "idle" && s.error && <span role="status">{s.error}</span>}
          {s.phase === "joined" && s.room === item.room && <span>Joined</span>}
          {(s.phase === "idle" || s.room !== item.room) && item.room.endsWith(`@${s.service}`) && (
            <button
              type="button"
              className={button}
              onClick={() => {
                const nick = item.nick || username;
                select(item.room, nick);
                setError("");
                try {
                  manager.open(item.room, nick, "", true);
                } catch (e) {
                  setError(e instanceof Error ? e.message : "Could not join");
                }
              }}
            >
              Join
            </button>
          )}
          <button className={button} type="button" disabled={busy || !b.ready} onClick={() => setDraft({ ...item, nick: item.nick || username })}>
            Edit
          </button>
          <button
            className={button}
            type="button"
            disabled={busy || !b.ready}
            onClick={() => {
              if (window.confirm(`Remove bookmark for ${item.room}?`)) void change(item.room);
            }}
          >
            Remove bookmark
          </button>
        </div>
      ))}
      {draft && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void change(draft.room, { ...draft, nick: draft.nick.trim(), name: draft.name.trim() });
          }}
        >
          <strong className="w-full break-all">{draft.room}</strong>
          <input className={input} aria-label="Bookmark name" placeholder="Bookmark name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input className={input} aria-label="Preferred nickname" placeholder="Preferred nickname" required value={draft.nick} onChange={(e) => setDraft({ ...draft, nick: e.target.value })} />
          <label>
            <input type="checkbox" checked={draft.autojoin} onChange={(e) => setDraft({ ...draft, autojoin: e.target.checked })} /> Autojoin
          </label>
          <button type="submit" className={button} disabled={busy || !b.ready}>
            Save bookmark
          </button>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => {
              setDraft(null);
              setError("");
            }}
          >
            Cancel
          </button>
        </form>
      )}
    </section>
  );
}
