"use client";

import { type RefObject, useState } from "react";
import type { UserProfile, XMPPClient } from "@/xmpp";
import { Avatar } from "./Avatar";

const labels = {
  fullName: "Display name",
  nickname: "Nickname",
  email: "Email",
  organization: "Organization",
  title: "Job title",
  about: "About me",
} satisfies Record<keyof UserProfile, string>;
const keys = Object.keys(labels) as (keyof UserProfile)[];

interface Props {
  clientRef: RefObject<XMPPClient | null>;
  account: string;
  peer?: string;
}

export default function ProfilePanel({ clientRef, account, peer }: Props) {
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState<UserProfile>();
  const [draft, setDraft] = useState<UserProfile>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dirty = !!original && !!draft && keys.some((key) => original[key] !== draft[key]);

  async function request(save: boolean) {
    if (busy) return;
    const client = clientRef.current;
    setOpen(true);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (!client?.isOnline || client.jid?.split("/")[0] !== account) throw new Error("Connection changed. Try again.");
      const profile = save && !peer && original && draft ? await client.saveProfile(original, draft) : await client.getProfile(peer);
      if (clientRef.current !== client) return;
      setOriginal(profile);
      setDraft(profile);
      if (save) setNotice("Profile saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="w-full max-w-xl rounded-xl border border-gray-300 p-5">
      <div className="flex items-center gap-3">
        <Avatar jid={peer ?? account} />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{peer ? "Contact profile" : "My profile"}</h2>
          <p className="break-all text-sm opacity-75">{peer ?? account}</p>
        </div>
        <button
          type="button"
          className="cursor-pointer rounded border px-3 py-1 text-sm"
          disabled={busy}
          aria-expanded={open}
          onClick={() => {
            if (open) setOpen(false);
            else if (dirty) setOpen(true);
            else void request(false);
          }}
        >
          {open ? "Close" : peer ? "View profile" : "Edit profile"}
        </button>
      </div>
      {open && (
        <div className="mt-4">
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <p role="status" className="text-sm">
            {busy ? "Contacting server…" : notice}
          </p>
          {peer &&
            draft &&
            (keys.some((key) => draft[key]) ? (
              <dl className="space-y-3">
                {keys
                  .filter((key) => draft[key])
                  .map((key) => (
                    <div key={key}>
                      <dt className="text-xs font-medium opacity-70">{labels[key]}</dt>
                      <dd className="whitespace-pre-wrap break-words">{draft[key]}</dd>
                    </div>
                  ))}
              </dl>
            ) : (
              <p>No public profile details available.</p>
            ))}
          {!peer && draft && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void request(true);
              }}
            >
              <p className="mb-3 text-sm opacity-75">Other XMPP users may see these details. Use test data in this playground.</p>
              <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}>
                {keys.map((key) => (
                  <label key={key} htmlFor={`vcard-${key}`} className={key === "about" ? "text-sm sm:col-span-2" : "text-sm"}>
                    {labels[key]}
                    {key === "about" ? (
                      <textarea
                        id={`vcard-${key}`}
                        className="mt-1 block w-full rounded border p-2"
                        rows={3}
                        value={draft[key]}
                        onChange={(e) => {
                          setDraft({ ...draft, [key]: e.target.value });
                          setNotice("");
                        }}
                      />
                    ) : (
                      <input
                        id={`vcard-${key}`}
                        className="mt-1 block w-full rounded border p-2"
                        type={key === "email" ? "email" : "text"}
                        value={draft[key]}
                        onChange={(e) => {
                          setDraft({ ...draft, [key]: e.target.value });
                          setNotice("");
                        }}
                      />
                    )}
                  </label>
                ))}
                <button className="cursor-pointer rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50" type="submit" disabled={!dirty}>
                  Save profile
                </button>
              </fieldset>
            </form>
          )}
          <button
            className="mt-3 cursor-pointer text-sm underline"
            type="button"
            disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm("Discard unsaved changes and reload?")) void request(false);
            }}
          >
            Reload profile
          </button>
        </div>
      )}
    </section>
  );
}
