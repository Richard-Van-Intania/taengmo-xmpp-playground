"use client";
import { useState } from "react";
import type { RosterItem } from "@/xmpp";
import { type PresenceState, receives, type SubscriptionAction, shares } from "@/xmpp/subscriptions";

interface Props {
  contacts: RosterItem[];
  state: PresenceState;
  blocked: ReadonlySet<string>;
  send: (peer: string, action: SubscriptionAction) => void;
  onDismiss: (peer: string) => void;
}
export default function SubscriptionPanel({ contacts, state, blocked, send, onDismiss }: Props) {
  const [notice, setNotice] = useState("");
  const isBlocked = (peer: string) => blocked.has(peer) || blocked.has(peer.split("@")[1]);
  const requests = [...state.requests].filter((peer) => !isBlocked(peer) && !contacts.some((c) => c.jid === peer && shares(c)));
  function action(peer: string, type: SubscriptionAction, label: string) {
    return (
      <button
        type="button"
        className="cursor-pointer rounded-md border px-2 py-1 text-sm hover:bg-blue-50 hover:text-blue-950"
        onClick={() => {
          try {
            send(peer, type);
            setNotice(`${label} · ${peer} · sent`);
          } catch (e) {
            setNotice(e instanceof Error ? e.message : String(e));
          }
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <section className="w-full max-w-xl rounded-xl border border-gray-300 p-5">
      <h2 className="text-lg font-semibold">Presence subscriptions</h2>
      <p className="text-sm opacity-75">Request access to see a contact’s status. Accepting a request shares yours.</p>
      {requests.length > 0 && (
        <div className="my-3 rounded-lg bg-amber-50 p-3 text-amber-950">
          <h3 className="font-medium">Incoming requests ({requests.length})</h3>
          {requests.map((peer) => (
            <div key={peer} className="flex flex-wrap items-center gap-2 py-2">
              <span className="mr-auto break-all">{peer}</span>
              {action(peer, "subscribed", "Accept")}
              {action(peer, "unsubscribed", "Decline")}
              <button type="button" onClick={() => onDismiss(peer)} className="cursor-pointer rounded-md border px-2 py-1 text-sm text-gray-500">
                Dismiss
              </button>
            </div>
          ))}
        </div>
      )}
      <p role="status" className="py-1 text-sm">
        {state.error || notice}
      </p>
      <div className="divide-y divide-gray-200">
        {contacts.map((c) => {
          const peer = c.jid;
          const denied = isBlocked(peer);
          const devices = [...(state.resources.get(peer)?.entries() ?? [])].sort((a, b) => b[1].priority - a[1].priority);
          const label = denied ? "Blocked" : !receives(c) ? "Not subscribed" : (devices[0]?.[1].label ?? "Offline");
          return (
            <div key={peer} className="py-3">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{c.name || peer}</strong>
                <span>{label}</span>
              </div>
              {!denied && (
                <>
                  <p className="text-xs opacity-75">
                    {shares(c) ? "You share your status" : "Your status is private"}
                    {c.pendingSubscription ? " · Request pending" : ""}
                  </p>
                  {receives(c) && devices.length > 0 && (
                    <details className="my-1 text-sm">
                      <summary className="cursor-pointer">
                        {devices.length} active {devices.length === 1 ? "resource" : "resources"}
                      </summary>
                      {devices.map(([jid, d]) => (
                        <p key={jid} className="break-all">
                          {jid} · {d.label} {d.status}
                        </p>
                      ))}
                    </details>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {receives(c) ? action(peer, "unsubscribe", "Unsubscribe") : c.pendingSubscription ? action(peer, "unsubscribe", "Cancel request") : action(peer, "subscribe", "Request presence")}
                    {shares(c) && action(peer, "unsubscribed", "Revoke access")}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
