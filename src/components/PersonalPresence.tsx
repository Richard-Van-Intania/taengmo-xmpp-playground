"use client";

import { type FormEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { PresenceOptions, PresenceShow, XMPPClient } from "@/xmpp";

const labels = { online: "Online", chat: "Free to chat", away: "Away", xa: "Extended away", dnd: "Do not disturb" } as const;

type Props = { clientRef: RefObject<XMPPClient | null>; online: boolean };

export default function PersonalPresence({ clientRef, online }: Props) {
  const [manual, setManual] = useState<PresenceOptions>({});
  const [minutes, setMinutes] = useState(5);
  const [idle, setIdle] = useState(false);
  const [error, setError] = useState("");
  const lastInput = useRef(0);
  const automatic = useRef(false);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const show = form.get("show") as PresenceShow | "online";
    const status = String(form.get("status")).trim();
    const next: PresenceOptions = { show: show === "online" ? undefined : show, status: status || undefined, priority: Number(form.get("priority")) };
    try {
      const client = clientRef.current;
      if (!online || !client?.isOnline) throw new Error("Waiting for connection");
      client.sendPresence(next);
      lastInput.current = Date.now();
      automatic.current = false;
      setIdle(false);
      setManual(next);
      setMinutes(Number(form.get("minutes")));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    const client = clientRef.current;
    if (!client || !online || minutes === 0 || (manual.show && manual.show !== "chat")) return;
    const interval = minutes * 60000;
    if (!lastInput.current) lastInput.current = Date.now();
    let timer: number | undefined;
    function transition(away: boolean) {
      if (away === automatic.current || !client?.isOnline || clientRef.current !== client) return;
      try {
        client.sendPresence(away ? { ...manual, show: "away" } : manual);
        automatic.current = away;
        setIdle(away);
        setError("");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
    function check() {
      const remaining = lastInput.current + interval - Date.now();
      if (remaining <= 0) transition(true);
      else timer = window.setTimeout(check, remaining);
    }
    function activity() {
      lastInput.current = Date.now();
      if (!automatic.current) return;
      transition(false);
      window.clearTimeout(timer);
      check();
    }
    function visible() {
      if (document.visibilityState === "visible") {
        window.clearTimeout(timer);
        check();
      }
    }
    check();
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
    for (const name of events) window.addEventListener(name, activity, { passive: true });
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, activity);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [clientRef, online, manual, minutes]);

  return (
    <form onSubmit={apply} className="w-full max-w-xl rounded-xl border border-gray-300 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">My presence</h2>
        <span role="status" className="rounded-full bg-blue-50 px-3 py-1 text-sm text-blue-900">
          {!online ? "Reconnecting…" : idle ? "Away (automatic)" : labels[manual.show ?? "online"]}
        </span>
      </div>
      <p className="my-2 wrap-break-word text-sm">
        {manual.status || "No status message"} · Priority {manual.priority ?? 0}
      </p>
      <fieldset disabled={!online} className="grid gap-3 disabled:opacity-50 sm:grid-cols-2">
        <label>
          Availability
          <select name="show" className="mt-1 block w-full rounded border p-2">
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Priority
          <input type="number" name="priority" defaultValue={0} min={-128} max={127} required className="mt-1 block w-full rounded border p-2" />
        </label>
        <label className="sm:col-span-2">
          Status message
          <input name="status" placeholder="Working on Taengmo" className="mt-1 block w-full rounded border p-2" />
        </label>
        <label>
          Automatic away
          <select name="minutes" defaultValue="5" className="mt-1 block w-full rounded border p-2">
            <option value="0">Off</option>
            {[1, 5, 10, 15, 30].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? "minute" : "minutes"}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="cursor-pointer self-end rounded bg-blue-600 px-4 py-2 text-white">
          Apply presence
        </button>
      </fieldset>
      <p className="mt-2 text-xs opacity-75">Automatic away tracks input in this tab while Online or Free to chat. Negative priority can prevent incoming chat delivery to this device.</p>
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
    </form>
  );
}
