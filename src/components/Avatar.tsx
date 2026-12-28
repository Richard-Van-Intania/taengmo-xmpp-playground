"use client";

import { createContext, type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from "react";
import type { XMPPClient } from "@/xmpp";
import type { Avatar as Picture } from "@/xmpp/avatar";

const Pictures = createContext<ReadonlyMap<string, Picture>>(new Map());
type Props = {
  clientRef: RefObject<XMPPClient | null>;
  account: string | null;
  peers: string[];
  children: ReactNode;
};

export function AvatarProvider({ clientRef, account, peers, children }: Props) {
  const [cache, setCache] = useState<{ owner: string; images: Map<string, Picture> }>();
  const key = JSON.stringify([...new Set(peers)].sort());
  useEffect(() => {
    const client = clientRef.current;
    if (!client?.isOnline || !account) return;
    const owner = account;
    const allowed = new Set<string>([owner, ...JSON.parse(key)]);
    const queue = new Set<string>();
    const versions = new Map<string, number>();
    const images = new Map<string, Picture>();
    let active = true;
    let running = 0;
    function drain() {
      while (active && running < 4 && queue.size) {
        const peer = queue.values().next().value;
        if (peer === undefined) break;
        queue.delete(peer);
        const version = versions.get(peer);
        running++;
        client
          ?.getAvatar(peer, images.get(peer))
          .then((value) => {
            if (!active || clientRef.current !== client || versions.get(peer) !== version || client.isBlocked(peer)) return;
            if (value) images.set(peer, value);
            else images.delete(peer);
            setCache({ owner, images: new Map(images) });
          })
          .catch((error) => {
            if (active) console.warn("Avatar unavailable", peer, error);
          })
          .finally(() => {
            running--;
            drain();
          });
      }
    }
    function refresh(peer: string) {
      if (!active || !allowed.has(peer) || client?.isBlocked(peer)) return;
      versions.set(peer, (versions.get(peer) ?? 0) + 1);
      queue.add(peer);
      drain();
    }
    // Refresh this account on focus as well, for servers that suppress self events.
    const onFocus = () => refresh(owner);
    window.addEventListener("focus", onFocus);
    client.onAvatarChange = refresh;
    for (const peer of allowed) refresh(peer);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      if (client.onAvatarChange === refresh) client.onAvatarChange = undefined;
    };
  }, [account, key, clientRef]);
  const visible = new Map<string, Picture>();
  if (account && cache?.owner === account) {
    for (const peer of [account, ...peers]) {
      const picture = cache.images.get(peer);
      if (picture) visible.set(peer, picture);
    }
  }
  return <Pictures.Provider value={visible}>{children}</Pictures.Provider>;
}

export function Avatar({ jid, label, large = false }: { jid: string; label?: string; large?: boolean }) {
  const picture = useContext(Pictures).get(jid.split("/")[0]);
  const size = large ? "size-16 text-xl" : "size-9 text-sm";
  const initial = Array.from((label || jid).trim())[0]?.toUpperCase() || "?";
  return (
    <span aria-hidden="true" className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-sky-100 font-semibold text-sky-900 ${size}`}>
      {picture ? (
        // biome-ignore lint/performance/noImgElement: Verified inline PNG from XMPP.
        <img className="size-full object-cover" src={picture.src} alt="" />
      ) : (
        initial
      )}
    </span>
  );
}

async function crop(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) throw Error("Choose a PNG, JPEG or WebP up to 8 MB.");
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d");
    if (!context) throw Error("Canvas unavailable");
    const side = Math.min(image.width, image.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 96, 96);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("Could not encode image"))), "image/png"));
  } finally {
    image.close();
  }
}

export function AvatarEditor({ account, clientRef }: { account: string; clientRef: RefObject<XMPPClient | null> }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ blob: Blob; url: string }>();
  const generation = useRef(0);
  async function choose(file: File) {
    const token = ++generation.current;
    setNotice("");
    setPreview(undefined);
    try {
      const blob = await crop(file);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (token === generation.current) setPreview({ blob, url: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}` });
    } catch {
      if (token === generation.current) setNotice("Choose a readable PNG, JPEG or WebP up to 8 MB.");
    }
  }
  async function publish(blob: Blob | null) {
    const client = clientRef.current;
    if (!client?.isOnline || client.jid?.split("/")[0] !== account || busy) return;
    generation.current++;
    setBusy(true);
    setNotice("");
    try {
      await client.setAvatar(blob);
      setPreview(undefined);
      setNotice(blob ? "Avatar published" : "Avatar removed");
    } catch (e) {
      setNotice(`Avatar update failed. ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="w-full max-w-xl rounded-xl border border-gray-300 p-5">
      <h2 className="text-lg font-semibold">My avatar</h2>
      <div className="mt-3 flex items-center gap-4">
        {preview ? (
          // biome-ignore lint/performance/noImgElement: Local PNG preview.
          <img alt="Cropped avatar preview" className="size-16 rounded-full" src={preview.url} />
        ) : (
          <Avatar jid={account} large />
        )}
        <div className="min-w-0">
          <input
            type="file"
            aria-label="Choose avatar"
            disabled={busy}
            accept="image/png,image/jpeg,image/webp"
            className="w-full text-sm file:mr-2 file:cursor-pointer file:rounded file:bg-sky-100 file:px-3 file:py-2 file:text-sky-950"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void choose(file);
            }}
          />
          <p className="mt-2 text-xs opacity-75">PNG, JPEG or WebP up to 8 MB. Centered square crop, 96 × 96.</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-3 text-sm">
        <button type="button" className="cursor-pointer rounded bg-blue-600 px-3 py-2 text-white disabled:opacity-50" disabled={!preview || busy} onClick={() => preview && void publish(preview.blob)}>
          {busy ? "Updating…" : "Publish avatar"}
        </button>
        {preview ? (
          <button type="button" disabled={busy} onClick={() => setPreview(undefined)}>
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className="cursor-pointer text-red-600"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Stop publishing your avatar? Previously downloaded copies may remain.")) void publish(null);
            }}
          >
            Remove avatar
          </button>
        )}
      </div>
      <p role="status" className="mt-2 text-sm">
        {notice}
      </p>
    </section>
  );
}
