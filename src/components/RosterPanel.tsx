"use client";
import { type FormEvent, useState } from "react";
import type { RosterItem, SaveRosterItemOptions } from "@/xmpp";

import { Avatar } from "./Avatar";

interface Props {
  unreadCounts: ReadonlyMap<string, number>;
  contacts: RosterItem[];
  selectedJid: string | null;
  onSelect: (jid: string) => void;
  disabled: boolean;
  blockedJids: ReadonlySet<string>;
  onSave: (options: SaveRosterItemOptions) => Promise<void>;
  onRemove: (jid: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export default function RosterPanel({ unreadCounts, contacts, selectedJid, onSelect, disabled, blockedJids, onSave, onRemove, onRefresh }: Props) {
  const [editing, setEditing] = useState<RosterItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = busy || disabled;
  async function run(action: () => Promise<void>) {
    if (locked) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const jid = String(data.get("jid")).trim();
    void run(async () => {
      if (!editing && contacts.some((c) => c.jid === jid)) throw new Error("Contact already exists");
      await onSave({
        jid,
        name: String(data.get("name")).trim(),
        groups: String(data.get("groups"))
          .split(",")
          .map((g) => g.trim())
          .filter(Boolean),
      });
      form.reset();
      setEditing(null);
    });
  }
  return (
    <section className="w-full max-w-xl rounded-xl border border-gray-300 p-5">
      <div className="mb-4 flex justify-between">
        <h2 className="text-lg font-semibold">Contacts ({contacts.length})</h2>
        <button type="button" className="cursor-pointer text-blue-600" disabled={locked} onClick={() => void run(onRefresh)}>
          Refresh
        </button>
      </div>
      <form key={editing?.jid ?? ""} onSubmit={submit}>
        <fieldset disabled={locked} className="mb-4 grid gap-2 disabled:opacity-50">
          <input className="rounded border p-2" required name="jid" aria-label="Contact JID" readOnly={!!editing} defaultValue={editing?.jid ?? ""} placeholder="charlie@localhost" />
          <input className="rounded border p-2" name="name" aria-label="Display name" defaultValue={editing?.name ?? ""} placeholder="Display name" />
          <input className="rounded border p-2" name="groups" aria-label="Groups" defaultValue={editing?.groups.join(", ") ?? ""} placeholder="Groups, e.g. Friends, Work" />
          <div className="flex gap-3">
            <button className="cursor-pointer rounded bg-blue-600 px-4 py-2 text-white" type="submit">
              {editing ? "Save changes" : "Add contact"}
            </button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setError("");
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </fieldset>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {!contacts.length && <p>Your contact list is empty.</p>}
      {contacts.map((c) => {
        const selected = c.jid === selectedJid;
        const blocked = blockedJids.has(c.jid) || blockedJids.has(c.jid.split("@")[1]);
        return (
          <div key={c.jid} className={`flex items-center gap-3 rounded-lg px-3 ${selected ? "bg-blue-100 text-blue-950" : "hover:bg-gray-100 hover:text-gray-950"}`}>
            <Avatar jid={c.jid} label={c.name ?? c.jid} />
            <button type="button" disabled={disabled} aria-pressed={selected} className="min-w-0 flex-1 cursor-pointer py-3 text-left" onClick={() => onSelect(c.jid)}>
              <span className="block break-all font-medium">
                {c.name || c.jid}
                {unreadCounts.has(c.jid) && (
                  <span aria-label={`${unreadCounts.get(c.jid)} unread`} role="img" className="ml-2 inline-flex min-w-5 justify-center rounded-full bg-blue-600 px-1.5 text-xs font-bold leading-5 text-white">
                    {unreadCounts.get(c.jid)}
                  </span>
                )}
                {blocked && <span className="ml-2 text-xs text-red-600">Blocked</span>}
              </span>
              {c.name && <span className="block break-all text-sm opacity-75">{c.jid}</span>}
              <span className="block text-xs opacity-75">
                Subscription: {c.subscription}
                {c.pendingSubscription ? " (pending)" : ""}
              </span>
              <span className="mt-1 flex flex-wrap gap-1">
                {c.groups.map((g) => (
                  <span className="rounded-full bg-blue-50 px-2 py-1 text-xs text-blue-800" key={g}>
                    {g}
                  </span>
                ))}
              </span>
            </button>
            <button
              type="button"
              className="cursor-pointer text-sm text-blue-600"
              disabled={locked}
              onClick={() => {
                setEditing(c);
                setError("");
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="cursor-pointer text-sm text-red-600"
              disabled={locked}
              onClick={() => {
                if (window.confirm("Remove " + c.jid + "? This can also cancel presence subscriptions."))
                  void run(async () => {
                    await onRemove(c.jid);
                    if (editing?.jid === c.jid) setEditing(null);
                  });
              }}
            >
              Remove
            </button>
          </div>
        );
      })}
    </section>
  );
}
