import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { XMPPClient } from "@/xmpp";

const storageKey = "taengmo.webpush.v1";
const button = "rounded-lg border px-3 py-2 text-sm disabled:opacity-50 cursor-pointer";
function read() {
  const raw = localStorage.getItem(storageKey);
  if (!raw) return null;
  const { account, node } = JSON.parse(raw);
  if (typeof account !== "string" || typeof node !== "string" || !/^[a-f0-9]{64}$/.test(node)) throw Error("Invalid saved push registration");
  return { account, node };
}
function decode(value: string) {
  const key = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  if (key.length !== 65 || key[0] !== 4) throw Error("Invalid VAPID public key");
  return key;
}
function supported() {
  return window.isSecureContext && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
}
async function subscribe(key: string, manual: boolean) {
  const registration = await navigator.serviceWorker.register("/taengmo-push.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const previous = await registration.pushManager.getSubscription();
  const applicationServerKey = decode(key);
  const oldKey = previous?.options.applicationServerKey;
  if (previous && oldKey && new Uint8Array(oldKey).every((b, i) => b === applicationServerKey[i]) && oldKey.byteLength === applicationServerKey.length) return previous;
  if (!manual) throw Error("Browser subscription changed. Enable again to renew.");
  if (previous) await previous.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
}
export default function PushPanel({ account, clientRef }: { account: string; clientRef: RefObject<XMPPClient | null> }) {
  const [state, setState] = useState<"off" | "on" | "other" | "unavailable">("off");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [saved, setSaved] = useState(false);
  const running = useRef(false);
  const run = useCallback(
    async (action: "enable" | "restore" | "test" | "disable" | "forget") => {
      const client = clientRef.current;
      if (!client?.isOnline || running.current) return;
      running.current = true;
      setBusy(true);
      setNotice("");
      try {
        if (!supported()) {
          setState("unavailable");
          return;
        }
        const current = read();
        const own = current?.account === account;
        setSaved(own);
        const check = () => {
          if (client !== clientRef.current || !client.isOnline || client.jid?.split("/")[0] !== account) throw Error("Connection changed. Try again.");
        };
        if (current && !own && action !== "forget") {
          setState("other");
          return;
        }
        if (action === "restore" && !current) {
          setState("off");
          return;
        }
        if (action === "disable" || action === "forget") {
          let cleanupPending = false;
          if (action === "disable" && current && own) {
            // Revoking the browser subscription must still work when the bridge is down.
            const results = await Promise.allSettled([client.webPush({ name: "disable", node: current.node }), client.webPush({ name: "remove", node: current.node })]);
            cleanupPending = results.some((result) => result.status === "rejected" && result.reason?.message !== "item-not-found");
          }
          const reg = await navigator.serviceWorker.getRegistration("/");
          const sub = await reg?.pushManager.getSubscription();
          if (sub && !(await sub.unsubscribe())) throw Error("Could not unsubscribe this browser");
          localStorage.removeItem(storageKey);
          setState("off");
          setSaved(false);
          setNotice(cleanupPending ? "Browser unsubscribed. Server cleanup could not be confirmed." : "Push is off for this browser.");
          return;
        }
        if (action === "test") {
          if (!current || !own) throw Error("Enable push first");
          await client.webPush({ name: "test", node: current.node });
          setNotice("Push service accepted the test. Check your OS notifications.");
          return;
        }
        if (Notification.permission !== "granted" && (action !== "enable" || (await Notification.requestPermission()) !== "granted")) throw Error("Allow notifications in browser site settings, then enable again.");
        const key = await client.webPush({ name: "key" });
        check();
        const subscription = await subscribe(key, action === "enable");
        check();
        const node = await client.webPush({ name: "register", subscription: subscription.toJSON() });
        check();
        localStorage.setItem(storageKey, JSON.stringify({ account, node }));
        setSaved(true);
        await client.webPush({ name: "enable", node });
        setState("on");
      } catch (e) {
        const reason = e instanceof Error ? e.message : "Unknown error";
        if (action === "enable" || action === "restore") setState("off");
        setNotice(reason === "service-unavailable" || reason === "remote-server-not-found" ? "Check mod_push and the push bridge, then retry." : reason);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [account, clientRef],
  );
  useEffect(() => {
    void run("restore");
    const update = (e: StorageEvent) => {
      if (e.key === storageKey) void run("restore");
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [run]);
  return (
    <section className="w-full max-w-2xl space-y-2 rounded-xl border p-4">
      <h2 className="font-semibold">Push notifications · {busy ? "Working…" : state === "on" ? "On" : state === "unavailable" ? "Unsupported" : "Off"}</h2>
      <p className="text-sm">Get a generic new message alert even after closing this tab. Push stays enabled when you disconnect. Turn it off before sharing this browser.</p>
      {state === "unavailable" ? (
        <p>Use a Web Push browser on HTTPS or localhost.</p>
      ) : state === "other" ? (
        <>
          <p>Another account has push enabled here. Sign in as that account to disable it or unsubscribe this browser.</p>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => {
              if (confirm("Stop notifications for the other account on this browser?")) void run("forget");
            }}
          >
            Unsubscribe browser
          </button>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          {state === "on" ? (
            <button type="button" className={button} disabled={busy} onClick={() => void run("test")}>
              Send test push
            </button>
          ) : (
            <button type="button" className={button} disabled={busy} onClick={() => void run("enable")}>
              Enable push
            </button>
          )}
          {saved && (
            <button type="button" className={button} disabled={busy} onClick={() => void run("disable")}>
              Disable push
            </button>
          )}
        </div>
      )}
      <p role="status" className="text-sm">
        {notice}
      </p>
    </section>
  );
}
