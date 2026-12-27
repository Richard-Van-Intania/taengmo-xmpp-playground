"use client";

import { type FormEvent, useState } from "react";

import type { RosterItem, SaveRosterItemOptions } from "@/xmpp";

interface Props {
  contacts: RosterItem[];
  disabled: boolean;
  blockedJids: ReadonlySet<string>;
  onSave: (options: SaveRosterItemOptions) => Promise<void>;
  onRemove: (jid: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export default function RosterPanel({ contacts, disabled, blockedJids, onSave, onRemove, onRefresh }: Props) {
  const [jid, setJid] = useState("");
  const [name, setName] = useState("");
  const [groups, setGroups] = useState("");

  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function resetForm() {
    setJid("");
    setName("");
    setGroups("");
    setEditing(false);
    setError(null);
  }

  function editContact(contact: RosterItem) {
    setJid(contact.jid);
    setName(contact.name ?? "");
    setGroups(contact.groups.join(", "));
    setEditing(true);
    setError(null);
  }

  async function run(action: () => Promise<void>) {
    if (busy || disabled) return;

    setBusy(true);
    setError(null);

    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    void run(async () => {
      const contactJid = jid.trim();

      if (!editing && contacts.some((contact) => contact.jid === contactJid)) {
        throw new Error("Contact already exists");
      }

      await onSave({
        jid: contactJid,
        name: name.trim(),
        groups: groups
          .split(",")
          .map((group) => group.trim())
          .filter(Boolean),
      });

      resetForm();
    });
  }

  function handleRemove(contact: RosterItem) {
    if (!window.confirm(`Remove ${contact.jid}? This can also cancel presence subscriptions.`)) {
      return;
    }

    void run(async () => {
      await onRemove(contact.jid);

      if (jid === contact.jid) {
        resetForm();
      }
    });
  }

  return (
    <section className="w-full max-w-xl rounded-xl border border-gray-300 p-5">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Contacts ({contacts.length})</h2>

        <button type="button" disabled={disabled || busy} onClick={() => void run(onRefresh)} className="cursor-pointer text-blue-600 disabled:opacity-40">
          Refresh
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mb-5 flex flex-col gap-3">
        <input required value={jid} disabled={disabled || busy || editing} onChange={(event) => setJid(event.target.value)} placeholder="charlie@localhost" className="rounded border p-2 disabled:opacity-50" />

        <input value={name} disabled={disabled || busy} onChange={(event) => setName(event.target.value)} placeholder="Display name" className="rounded border p-2" />

        <input value={groups} disabled={disabled || busy} onChange={(event) => setGroups(event.target.value)} placeholder="Groups, e.g. Friends, Work" className="rounded border p-2" />

        <div className="flex gap-2">
          <button type="submit" disabled={disabled || busy} className="cursor-pointer rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-40">
            {editing ? "Save changes" : "Add contact"}
          </button>

          {editing && (
            <button type="button" disabled={busy} onClick={resetForm} className="cursor-pointer rounded border px-4 py-2">
              Cancel
            </button>
          )}
        </div>
      </form>

      {error && <p className="mb-3 text-sm text-red-500">{error}</p>}

      {contacts.length === 0 && <p className="text-sm text-gray-500">Your contact list is empty.</p>}

      <div className="divide-y divide-gray-200">
        {contacts.map((contact) => (
          <div key={contact.jid} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <div className="font-medium">
                {contact.name || contact.jid}

                {blockedJids.has(contact.jid) && <span className="ml-2 text-xs text-red-500">Blocked</span>}
              </div>

              <p className="break-all text-sm text-gray-500">{contact.jid}</p>

              <p className="text-xs text-gray-500">Subscription: {contact.subscription}</p>

              {contact.pendingSubscription && <p className="text-xs text-amber-600">Subscription pending</p>}

              <div className="mt-1 flex flex-wrap gap-1">
                {contact.groups.map((group) => (
                  <span key={group} className="rounded-full bg-blue-100 px-2 py-1 text-xs text-blue-700">
                    {group}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex gap-3">
              <button type="button" disabled={disabled || busy} onClick={() => editContact(contact)} className="cursor-pointer text-sm text-blue-600 disabled:opacity-40">
                Edit
              </button>

              <button type="button" disabled={disabled || busy} onClick={() => handleRemove(contact)} className="cursor-pointer text-sm text-red-600 disabled:opacity-40">
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
