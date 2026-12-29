import { useState } from "react";
import type { MucSession } from "@/xmpp/muc";
import type { Changes, RoomSettings } from "@/xmpp/room-config";

const button = "rounded border px-3 py-2 text-sm cursor-pointer disabled:opacity-50";
const input = "block w-full rounded border bg-transparent p-2";
export default function RoomSettingsPanel({ session, room }: { session: MucSession; room: string }) {
  const [settings, setSettings] = useState<RoomSettings | null>(null);
  const [changes, setChanges] = useState<Changes>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [reason, setReason] = useState("");
  function close() {
    setSettings(null);
    setChanges({});
    setConfirmation("");
    setReason("");
    setError("");
    setNotice("");
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Room operation failed");
    } finally {
      setBusy(false);
    }
  }
  async function load() {
    const fresh = await session.loadSettings(room);
    setSettings(fresh);
    setChanges({});
    setConfirmation("");
    setReason("");
  }
  const protectedRoom = (changes.passwordprotectedroom ?? settings?.controls.find((c) => c.key === "passwordprotectedroom")?.value) === "1";
  return (
    <div className="space-y-3 rounded border p-3">
      <button type="button" className={button} disabled={busy} onClick={() => (settings ? close() : void run(load))}>
        {settings ? "Close settings" : "Room settings"}
      </button>
      {busy && <span role="status"> Working…</span>}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="text-red-500">
          {error}
        </p>
      )}
      {settings && (
        <fieldset disabled={busy} className="space-y-3">
          <legend className="font-semibold">Owner settings for {room}</legend>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (changes.membersonly === "1" && !window.confirm("Switch to members only? Occupants without membership may be removed.")) return;
              void run(async () => {
                await session.saveSettings(settings, changes);
                setChanges({});
                setSettings(null);
                setNotice("Settings submitted. If reload fails, reopen settings to verify.");
                await load();
                setNotice("Settings saved and reloaded.");
              });
            }}
          >
            {settings.controls.map((c) => {
              if (c.key === "roomsecret" && !protectedRoom) return null;
              const value = changes[c.key] ?? c.value;
              function update(next: string) {
                setNotice("");
                setError("");
                setChanges((prev) => ({ ...prev, [c.key]: next }));
              }
              return (
                <label htmlFor={`room-${c.key}`} className="block text-sm" key={c.key}>
                  {c.toggle ? (
                    <>
                      <input id={`room-${c.key}`} type="checkbox" checked={value === "1"} onChange={(e) => update(e.target.checked ? "1" : "0")} /> {c.label}
                    </>
                  ) : (
                    <>
                      {c.label}
                      {c.options.length ? (
                        <select id={`room-${c.key}`} className={input} value={value} onChange={(e) => update(e.target.value)}>
                          {!c.options.some((o) => o.value === value) && <option value={value}>{value || "Server default"}</option>}
                          {c.options.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={`room-${c.key}`}
                          className={input}
                          type={c.key === "roomsecret" ? "password" : "text"}
                          autoComplete={c.key === "roomsecret" ? "new-password" : "off"}
                          placeholder={c.key === "roomsecret" ? "Leave blank to keep existing password" : undefined}
                          value={value}
                          onChange={(e) => update(e.target.value)}
                        />
                      )}
                    </>
                  )}
                </label>
              );
            })}
            <div className="flex gap-2">
              <button type="submit" className={button} disabled={!settings.controls.some((c) => changes[c.key] !== undefined && changes[c.key] !== c.value)}>
                Save settings
              </button>
              <button type="button" className={button} onClick={() => void run(load)}>
                Reload settings
              </button>
            </div>
          </form>
          <details className="border-t pt-3">
            <summary className="cursor-pointer text-red-500">Destroy room</summary>
            <p className="my-2">This removes all participants and deletes the room configuration. Type {room} to confirm.</p>
            <input className={input} aria-label="Confirm room JID" autoComplete="off" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
            <input className={input} aria-label="Reason for destroying room" placeholder="Optional reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button type="button" className="rounded bg-red-700 p-2 text-white disabled:opacity-40" disabled={confirmation !== room} onClick={() => void run(() => session.destroyRoom(room, confirmation, reason))}>
              Permanently destroy room
            </button>
          </details>
        </fieldset>
      )}
    </div>
  );
}
