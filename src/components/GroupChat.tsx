import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MucSession } from "@/xmpp/muc";
import RoomBookmarks from "./RoomBookmarks";
import RoomBrowser from "./RoomBrowser";
import RoomSettingsPanel from "./RoomSettingsPanel";

const input = "min-w-0 flex-1 rounded border px-3 py-2";
const button = "cursor-pointer rounded border px-3 py-2 disabled:opacity-50";
export default function GroupChat({ session, username }: { session: MucSession; username: string }) {
  const s = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const [name, setName] = useState(s.room.split("@")[0]);
  const [nick, setNick] = useState(s.nick || username);
  const [error, setError] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const last = s.lines.at(-1)?.key;
  useEffect(() => {
    if (last && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [last]);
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
  return (
    <section className="w-full max-w-3xl space-y-3 rounded-xl border p-4">
      <h2 className="text-xl font-semibold">Group chat</h2>
      <p className="text-sm opacity-75">{s.phase === "idle" ? s.service || "Waiting for room service discovery" : `${s.room} · ${s.phase}`}</p>
      {(error || s.error) && (
        <p role="alert" className="text-red-500">
          {error || s.error}
        </p>
      )}
      <RoomBookmarks
        session={session}
        username={username}
        select={(room, preferred) => {
          setName(room);
          setNick(preferred);
        }}
      />
      {s.service && <RoomBrowser session={session} current={s.phase === "idle" ? null : s.room} select={setName} />}
      {s.invites.map((i) => (
        <div key={i.room} className="flex flex-wrap items-center gap-2">
          {i.from} invited you to {i.room}
          <button
            type="button"
            className={button}
            disabled={s.phase !== "idle"}
            onClick={() =>
              void run(() => {
                session.join(i.room, nick, i.password);
                setName(i.room.split("@")[0]);
              })
            }
          >
            Accept
          </button>
          <button type="button" className={button} onClick={() => void run(() => session.decline(i))}>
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
            void run(() => session.join(name, nick, String(data.get("password") || "")));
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
          {s.subject && <p>{s.subject}</p>}
          <details open>
            <summary>Participants ({s.members.length})</summary>
            {s.members.map((m) => (
              <div key={m.nick} className="flex flex-wrap items-center gap-2 py-1">
                <strong>{m.nick}</strong> {m.role} · {m.affiliation}
                {me?.role === "moderator" && m.nick !== s.nick && (
                  <>
                    {(me.affiliation === "owner" || me.affiliation === "admin") && (
                      <button type="button" className={button} onClick={() => void run(() => session.changeRole(m.nick, m.role === "moderator" ? "participant" : "moderator"))}>
                        {m.role === "moderator" ? "Remove moderator" : "Make moderator"}
                      </button>
                    )}
                    {m.role !== "moderator" && (
                      <>
                        <button type="button" className={button} onClick={() => void run(() => session.changeRole(m.nick, m.role === "visitor" ? "participant" : "visitor"))}>
                          {m.role === "visitor" ? "Give voice" : "Mute"}
                        </button>
                        <button
                          type="button"
                          className={button}
                          onClick={() => {
                            if (window.confirm(`Kick ${m.nick}?`)) void run(() => session.changeRole(m.nick, "none"));
                          }}
                        >
                          Kick
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            ))}
          </details>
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
          <div ref={log} role="log" aria-label="Room messages" className="max-h-72 space-y-2 overflow-y-auto rounded border p-3">
            {!last && <p>No room messages yet.</p>}
            {s.lines.map((l) => (
              <div key={l.key}>
                <strong>{l.nick || "Room"}</strong> <small>{new Date(l.time).toLocaleString()}</small>
                <p className="whitespace-pre-wrap break-words">{l.body}</p>
              </div>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              void run(() => {
                session.post(String(new FormData(form).get("body")));
                form.reset();
              });
            }}
          >
            <input className={input} name="body" required aria-label="Room message" placeholder={`Message ${s.room}`} />
            <button type="submit" className={button} disabled={me?.role === "visitor"}>
              Send to room
            </button>
          </form>
        </>
      )}
    </section>
  );
}
