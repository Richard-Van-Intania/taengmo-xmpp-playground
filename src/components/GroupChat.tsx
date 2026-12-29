import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MucSession } from "@/xmpp/muc";
import type { Rooms } from "@/xmpp/rooms";
import type { UploadService } from "@/xmpp/upload";
import MessageSearch from "./MessageSearch";
import RoomBookmarks from "./RoomBookmarks";
import RoomBrowser from "./RoomBrowser";
import { type Action, MentionAlerts, RoomComposer, RoomMessage } from "./RoomMessages";
import RoomModeration from "./RoomModeration";
import RoomSettingsPanel from "./RoomSettingsPanel";
import RoomTools from "./RoomTools";

const input = "min-w-0 flex-1 rounded border px-3 py-2";
const button = "cursor-pointer rounded border px-3 py-2 disabled:opacity-50";
export default function GroupChat({ session: manager, username, service }: { service: UploadService | null; session: Rooms; username: string }) {
  const { active, rooms } = useSyncExternalStore(manager.subscribe, manager.snapshot, manager.snapshot);
  const session = rooms.find((r) => r.snapshot().room === active) ?? manager.lobby;
  const total = rooms.reduce((sum, r) => sum + r.snapshot().unread, 0);
  return (
    <section className="w-full max-w-3xl space-y-3 rounded-xl border p-4">
      <h2 className="text-xl font-semibold">Group chat {total > 0 && <span> · {total} unread</span>}</h2>
      <nav aria-label="Group rooms" className="flex flex-wrap gap-2">
        {rooms.map((r) => {
          const { room, unread, phase, mentionCount, whispers } = r.snapshot();
          return (
            <button type="button" key={room} aria-pressed={room === active} onClick={() => manager.select(room)} className={button + (room === active ? " bg-blue-700 text-white" : "")}>
              {whispers.some((w) => !w.read) && <span>Private ({whispers.filter((w) => !w.read).length}) </span>}
              {room.split("@")[0]} {phase !== "joined" && (phase === "idle" ? "(check room)" : phase)}
              {mentionCount > 0 && <span className="rounded bg-amber-300 px-1 text-black">@ {mentionCount}</span>}
              {unread > 0 && <span className="ml-2 rounded-full bg-red-600 px-2 text-white">{unread}</span>}
            </button>
          );
        })}
        <button type="button" className={button} aria-pressed={!active} onClick={() => manager.select("")}>
          + Join room
        </button>
      </nav>
      <MentionAlerts manager={manager} />
      <RoomView service={service} key={active} session={session} username={username} manager={manager} />
    </section>
  );
}
function RoomView({ session, username, manager, service }: { service: UploadService | null; session: MucSession; username: string; manager: Rooms }) {
  const lobby = useSyncExternalStore(manager.lobby.subscribe, manager.lobby.snapshot, manager.lobby.snapshot);
  const s = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const [name, setName] = useState(s.room.split("@")[0] || manager.selection);
  const [nick, setNick] = useState(s.nick || username);
  const [error, setError] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const references = new Map(s.lines.filter((l) => l.archiveId).map((l) => [l.archiveId, l]));
  const log = useRef<HTMLDivElement>(null);
  const last = s.lines.at(-1)?.key;
  const bottom = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<{ key: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const view = log.current;
    if (!view || (!s.lines.length && !s.loading)) return;
    if (anchor.current && !s.loading) {
      const keep = anchor.current;
      const row = Array.from(view.querySelectorAll<HTMLElement>("[data-line]")).find((e) => e.dataset.line === keep.key);
      if (row) view.scrollTop += row.getBoundingClientRect().top - keep.top;
      anchor.current = null;
    } else if (pinned.current && !anchor.current) view.scrollTop = view.scrollHeight;
  }, [s.loading, s.lines]);
  useEffect(() => {
    const target = bottom.current;
    if (!target || !s.unread || !last || s.loading) return;
    let visible = false;
    const mark = () => {
      if (visible && document.visibilityState === "visible" && manager.snapshot().active === s.room && session.snapshot().lines.at(-1)?.key === last) session.read();
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      mark();
    });
    observer.observe(target);
    document.addEventListener("visibilitychange", mark);
    return () => {
      visible = false;
      observer.disconnect();
      document.removeEventListener("visibilitychange", mark);
    };
  }, [session, manager, s.room, s.unread, last, s.loading]);
  async function run(action: () => void | Promise<void>) {
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const me = s.members.find((m) => m.nick === s.nick);
  const joined = s.phase === "joined";
  function loadOlder() {
    const row = log.current?.querySelector<HTMLElement>("[data-line]");
    if (row?.dataset.line) anchor.current = { key: row.dataset.line, top: row.getBoundingClientRect().top };
    pinned.current = false;
    return session.history(true);
  }
  return (
    <div className="space-y-3">
      <p className="text-sm opacity-75">{s.phase === "idle" ? s.service || "Waiting for room service discovery" : `${s.room} · ${s.phase}`}</p>
      {(error || s.error) && (
        <p role="alert" className="text-red-500">
          {error || s.error}
        </p>
      )}
      {session !== manager.lobby && s.phase === "idle" && (
        <button type="button" className={button} onClick={() => manager.close(s.room)}>
          Dismiss room
        </button>
      )}
      <RoomBookmarks
        manager={manager}
        session={session}
        username={username}
        select={(room, preferred) => {
          setName(room);
          setNick(preferred);
        }}
      />
      {s.service && (
        <RoomBrowser
          session={session}
          current={s.phase === "idle" ? null : s.room}
          select={(room) => {
            const open = manager.snapshot().rooms.some((r) => r.snapshot().room === room);
            if (open) {
              manager.select(room);
              return;
            }
            manager.selection = room;
            setName(room);
            manager.select("");
          }}
        />
      )}
      {lobby.invites.map((i) => (
        <div key={i.room} className="flex flex-wrap items-center gap-2">
          {i.from} invited you to {i.room}
          <button
            type="button"
            className={button}
            onClick={() =>
              void run(() => {
                manager.open(i.room, username, i.password);
                setName(i.room.split("@")[0]);
              })
            }
          >
            Accept
          </button>
          <button type="button" className={button} onClick={() => void run(() => manager.lobby.decline(i))}>
            Decline
          </button>
        </div>
      ))}
      {s.phase === "idle" && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void run(() => manager.open(name, nick, String(data.get("password") || "")));
          }}
        >
          <p className="text-sm">Joining a new room creates it with server defaults. Other users may be able to find and enter it.</p>
          <div className="flex flex-wrap gap-2">
            <input className={input} aria-label="Room name" placeholder="Room name" required value={name} onChange={(e) => setName(e.target.value)} />
            <input className={input} aria-label="Room nickname" placeholder="Nickname" required value={nick} onChange={(e) => setNick(e.target.value)} />
            <input className={input} key={name} name="password" aria-label="Existing room password" type="password" placeholder="Password if required" autoComplete="off" />
            <button className={button} disabled={!s.service} type="submit">
              Join or create
            </button>
          </div>
        </form>
      )}
      {joined && (
        <>
          <div className="flex items-center justify-between">
            Joined as {s.nick}
            <button type="button" className={button} onClick={() => void run(() => session.leave())}>
              Leave room
            </button>
          </div>
          {me?.affiliation === "owner" && <RoomSettingsPanel key={s.room} room={s.room} session={session} />}
          {s.subject && (
            <p className="break-words">
              <strong>Topic</strong> {s.subject}
            </p>
          )}
          <details className="space-y-2">
            <summary className="cursor-pointer">Topic and nickname</summary>
            <form
              key={`nick-${s.nick}`}
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const value = String(new FormData(e.currentTarget).get("nickname") ?? "");
                void run(() => session.changeNickname(value));
              }}
            >
              <input name="nickname" className={input} aria-label="New room nickname" defaultValue={s.nick} required />
              <button type="submit" className={button}>
                Change nickname
              </button>
            </form>
            {me && me.role !== "visitor" && (
              <form
                key={`topic-${s.subject}`}
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const value = String(new FormData(e.currentTarget).get("topic") ?? "");
                  void run(() => session.setSubject(value));
                }}
              >
                <input name="topic" className={input} aria-label="Room topic" placeholder="Leave blank to clear the topic" defaultValue={s.subject} />
                <button type="submit" className={button}>
                  Set topic
                </button>
              </form>
            )}
            <small>Room permissions apply. Changing your nickname here leaves your bookmark unchanged.</small>
          </details>
          {me?.role === "moderator" && !s.moderation && <small className="block">This room has not advertised message moderation (XEP-0425).</small>}
          <RoomTools key={me?.visit} session={session} />
          <RoomModeration key={JSON.stringify([s.room, me?.visit, me?.role, me?.affiliation])} session={session} />
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              void run(() => {
                session.invite(String(new FormData(form).get("peer")).trim());
                form.reset();
              });
            }}
          >
            <input required className={input} name="peer" aria-label="Invite contact" placeholder="charlie@localhost" />
            <button className={button} type="submit">
              Invite
            </button>
          </form>
          <MessageSearch
            scope={s.room}
            container={log}
            more={!!s.cursor}
            loading={s.loading}
            load={loadOlder}
            entries={s.lines.filter((line) => !line.removed).map((line) => ({ key: line.key, text: line.body, file: line.url, sender: line.nick, time: line.time }))}
          />
          <div className="flex items-center gap-2 text-sm" role="status">
            {s.loading ? (
              "Loading room history…"
            ) : s.historyError ? (
              <>
                <span>Archive unavailable ({s.historyError}). Live chat still works.</span>
                <button type="button" className={button} onClick={() => void session.history(!!s.cursor)}>
                  Retry
                </button>
              </>
            ) : s.cursor ? (
              <button type="button" className={button} onClick={loadOlder}>
                Load older messages
              </button>
            ) : s.loaded ? (
              "Beginning of available history"
            ) : null}
          </div>
          {s.unread > 0 && (
            <button
              type="button"
              className={button}
              onClick={() => {
                pinned.current = true;
                if (log.current) log.current.scrollTop = log.current.scrollHeight;
                bottom.current?.scrollIntoView({ block: "nearest" });
              }}
            >
              Jump to latest ({s.unread})
            </button>
          )}
          <div
            ref={log}
            onScroll={(e) => {
              const v = e.currentTarget;
              pinned.current = v.scrollHeight - v.scrollTop - v.clientHeight < 24;
            }}
            role="log"
            aria-label="Room messages"
            className="max-h-72 space-y-2 overflow-y-auto rounded border p-3"
          >
            {!last && <p>No room messages yet.</p>}
            {s.lines.map((l) => (
              <RoomMessage key={l.key} line={l} session={session} quoted={l.reply ? references.get(l.reply.id) : undefined} start={setAction} run={run} />
            ))}
            <div ref={bottom} className="h-px" />
          </div>
          <p aria-live="polite" className="min-h-5 text-sm">
            {s.typing.length > 0 && (
              <>
                {s.typing.join(", ")} {s.typing.length === 1 ? "is" : "are"} typing…
              </>
            )}
          </p>
          <RoomComposer key={action ? action.kind + action.key : "write"} action={action} cancel={() => setAction(null)} service={service} session={session} run={run} />
          {s.lines.some((l) => !l.removed && !l.archiveId) && <small className="block">Replies and reactions need a room-assigned message ID.</small>}
          {!s.occupants && !s.publicJids && <small className="block">Unsend requires verified occupant identities in this room.</small>}
        </>
      )}
    </div>
  );
}
