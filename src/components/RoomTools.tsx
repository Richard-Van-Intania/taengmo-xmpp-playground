import { useEffect, useState } from "react";
import type { MucSession } from "@/xmpp/muc";
import type { Preference } from "@/xmpp/room-tools";

const btn = "rounded border px-2 py-1 text-sm disabled:opacity-50 cursor-pointer";
export default function RoomTools({ session }: { session: MucSession }) {
  const s = session.snapshot();
  const me = s.members.find((m) => m.nick === s.nick);
  const [visit, select] = useState("");
  const [error, setError] = useState("");
  const [asked, setAsked] = useState(false);
  const [saving, setSaving] = useState(false);
  const peer = s.members.find((m) => m.visit === visit);
  const rows = s.whispers.filter((w) => w.visit === visit);
  const peers = new Map(s.whispers.map((w) => [w.visit, w.nick]));
  for (const m of s.members) if (m.nick !== s.nick) peers.set(m.visit, m.nick);
  function run(fn: () => void) {
    setError("");
    try {
      fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    }
  }
  useEffect(() => {
    const mark = () => {
      if (visit && document.visibilityState === "visible") session.readPrivate(visit);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [session, visit]);
  async function save(file: File | null) {
    setSaving(true);
    try {
      await session.picture(file);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {s.picture && <span role="img" aria-label="Room avatar" className="size-12 rounded-full bg-cover" style={{ backgroundImage: `url(${s.picture})` }} />}
        <details className="flex-1">
          <summary className="cursor-pointer">Room avatar and notifications</summary>
          <div className="my-2 flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={saving} onClick={() => void session.picture()}>
              Reload avatar
            </button>
            {me?.affiliation === "owner" && (
              <>
                <label className={btn}>
                  Upload avatar
                  <input
                    type="file"
                    className="sr-only"
                    disabled={saving}
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void save(file);
                    }}
                  />
                </label>
                {s.picture && (
                  <button
                    type="button"
                    className={btn}
                    disabled={saving}
                    onClick={() => {
                      if (window.confirm("Remove this room avatar?")) void save(null);
                    }}
                  >
                    Remove avatar
                  </button>
                )}
              </>
            )}
            {s.pictureError && <small>Room avatar unavailable — {s.pictureError}</small>}
          </div>
          <label>
            Desktop alerts for this room{" "}
            <select className={btn} value={s.preference} onChange={(e) => session.preferences(e.target.value as Preference, s.markers)}>
              <option value="mentions">Mentions only</option>
              <option value="all">All messages</option>
              <option value="mute">Mute</option>
            </select>
          </label>
          <small className="block">Enable desktop alerts above. Unread badges stay on.</small>
          <label className="block">
            <input type="checkbox" checked={s.markers} disabled={!s.stableIds && !s.markers} onChange={(e) => session.preferences(s.preference, e.target.checked)} /> Share read markers with this room
          </label>
          {!s.stableIds && <small>Waiting for room support for stable message IDs.</small>}
        </details>
      </div>
      {s.storageError && <p role="alert">Room settings and unread counts may not persist. Browser storage unavailable.</p>}
      {me?.role === "visitor" && (
        <button
          type="button"
          className={btn}
          onClick={() =>
            run(() => {
              session.requestVoice();
              setAsked(true);
            })
          }
        >
          {asked ? "Request voice again" : "Request voice"}
        </button>
      )}
      {me?.role === "moderator" &&
        s.requests.map((r) => (
          <div className="flex gap-2 items-center" key={r.visit}>
            {r.nick} requests voice
            <button className={btn} type="button" onClick={() => run(() => session.answerVoice(r, true))}>
              Approve voice
            </button>
            <button className={btn} type="button" onClick={() => run(() => session.answerVoice(r, false))}>
              Dismiss
            </button>
          </div>
        ))}
      <label>
        Private room chat{" "}
        <select
          className={btn}
          value={visit}
          onChange={(e) => {
            select(e.target.value);
            setError("");
          }}
        >
          <option value="">Choose participant</option>
          {Array.from(peers, ([id, name]) => {
            const unread = s.whispers.filter((w) => w.visit === id && !w.read).length;
            return (
              <option key={id} value={id}>
                {name}
                {s.members.some((m) => m.visit === id) ? "" : " (left)"}
                {unread ? ` · ${unread} unread` : ""}
              </option>
            );
          })}
        </select>
      </label>
      {visit && (
        <div className="rounded border p-3 space-y-2">
          <strong>Private · {peers.get(visit)}</strong>
          <small className="block">Only this participant is addressed. This panel clears on leaving or refreshing. The server may archive messages.</small>
          <div className="max-h-56 overflow-auto">
            {rows.map((w) => (
              <p key={JSON.stringify([w.id, w.outgoing])} className="whitespace-pre-wrap break-words">
                <strong>{w.outgoing ? "You" : w.nick}</strong> {w.body}
              </p>
            ))}
          </div>
          {peer ? (
            <form
              className="flex gap-2"
              key={visit}
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                run(() => {
                  session.whisper(visit, String(new FormData(form).get("text") ?? ""));
                  form.reset();
                });
              }}
            >
              <input required name="text" aria-label="Private message" className="min-w-0 flex-1 rounded border px-2" />
              <button className={btn} type="submit">
                Send privately
              </button>
            </form>
          ) : (
            <p>Participant left. Select their new visit to start another chat.</p>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
