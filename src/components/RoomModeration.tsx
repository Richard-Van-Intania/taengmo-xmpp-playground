import { useState } from "react";
import { actionsFor, type ListKind, type MucSession } from "@/xmpp/muc";

const button = "cursor-pointer rounded border px-3 py-1 text-sm disabled:opacity-50";
const lists = { owner: "Owners", outcast: "Banned users", member: "Members", admin: "Administrators" };
const remove = { owner: "Demote to admin", outcast: "Unban", member: "Revoke membership", admin: "Demote to member" };
type Choice = { label: string; target: string; execute: (reason: string) => Promise<void> };

export default function RoomModeration({ session }: { session: MucSession }) {
  const { members, nick, moderationNotice } = session.snapshot();
  const me = members.find((m) => m.nick === nick);
  const owner = me?.affiliation === "owner";
  const manage = me?.role === "moderator" && (owner || me.affiliation === "admin");
  const [list, setList] = useState<ListKind | null>(null);
  const [rows, setRows] = useState<{ jid: string; reason: string }[]>([]);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState("");
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setInfo("");
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Room command failed");
    } finally {
      setBusy(false);
    }
  }
  function choose(action: Choice) {
    setInfo("");
    setError("");
    setChoice(action);
  }
  async function show(kind: ListKind) {
    setList(null);
    setRows([]);
    const entries = await session.affiliations(kind);
    setRows(entries);
    setList(kind);
  }
  return (
    <div className="space-y-2">
      {moderationNotice && (
        <p role="status" className="break-words rounded border p-2">
          {moderationNotice}
        </p>
      )}
      <details open>
        <summary>Participants ({members.length})</summary>
        {members.map((m) => (
          <div key={m.visit} className="flex flex-wrap items-center gap-2 py-1">
            <strong>{m.nick}</strong> {m.role} · {m.affiliation}
            {me &&
              actionsFor(me, m).map((action) => (
                <button type="button" key={action} className={button} disabled={busy || !!choice} onClick={() => choose({ label: action, target: m.nick, execute: (reason) => session.moderate(m, action, reason) })}>
                  {action}
                </button>
              ))}
            {manage && m.nick !== nick && !m.jid && <small>Account actions unavailable while the room hides this address.</small>}
          </div>
        ))}
      </details>
      {manage && (
        <div className="rounded-lg border p-3 space-y-2">
          <h3 className="font-semibold">Room moderation</h3>
          <div className="flex flex-wrap gap-2">
            {(["outcast", "member", "admin", "owner"] as const).map(
              (kind) =>
                (owner || (kind !== "admin" && kind !== "owner")) && (
                  <button type="button" className={button} key={kind} disabled={busy || !!choice} aria-pressed={list === kind} onClick={() => void run(() => show(kind))}>
                    {lists[kind]}
                  </button>
                ),
            )}
            {list && (
              <button
                type="button"
                className={button}
                disabled={busy || !!choice}
                onClick={() => {
                  setList(null);
                  setRows([]);
                }}
              >
                Close list
              </button>
            )}
          </div>
          {list && (
            <>
              <p>
                {lists[list]} ({rows.length})
              </p>
              {rows.map((row) => (
                <div key={row.jid} className="flex flex-wrap items-center gap-2 break-all">
                  {row.jid} {row.reason && <span>— {row.reason}</span>}
                  {row.jid !== me?.jid && row.jid !== session.account && (list !== "owner" || rows.length > 1) && (
                    <button type="button" disabled={busy || !!choice} className={button} onClick={() => choose({ label: remove[list], target: row.jid, execute: (reason) => session.removeAffiliation(list, row.jid, reason) })}>
                      {remove[list]}
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {choice && (
        <form
          className="space-y-2 rounded-lg border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
            void run(async () => {
              await choice.execute(reason);
              setInfo(`${choice.label} — ${choice.target} confirmed by the room.`);
              setChoice(null);
              if (list) await show(list);
            });
          }}
        >
          <strong>
            {choice.label} — {choice.target}?
          </strong>
          {choice.label === "Ban" && <p>This removes the account and prevents it from rejoining until unbanned.</p>}
          {choice.label === "Unban" && <p>Unbanning does not restore membership.</p>}
          {choice.label === "Make owner" && (
            <label className="block">
              <input type="checkbox" required /> Grant full room control, including room destruction and ownership changes.
            </label>
          )}
          {choice.label === "Make admin" && <p>Admins can ban users and manage membership.</p>}
          <label className="block">
            Reason (optional, may be visible to others)
            <input className="block w-full rounded border p-2" name="reason" maxLength={500} disabled={busy} />
          </label>
          <div className="flex gap-2">
            <button type="submit" className={`${button} bg-blue-700 text-white`} disabled={busy}>
              Confirm {choice.label}
            </button>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => {
                setChoice(null);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {busy && <p role="status">Waiting for the room…</p>}
      {info && <p role="status">{info}</p>}
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
