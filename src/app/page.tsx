"use client";

import { useEffect, useRef, useState } from "react";

import { type ConnectionStatus, NS, XMPPClient } from "@/xmpp";

export default function Home() {
  const clientRef = useRef<XMPPClient | null>(null);

  const [status, setStatus] = useState<ConnectionStatus>("disconnected");

  const [jid, setJid] = useState<string | null>(null);

  function connect() {
    const password = window.prompt("Alice's password");

    if (password === null) return;

    clientRef.current?.disconnect();

    const client = new XMPPClient({
      url: "wss://localhost:5443/websocket",
      domain: "localhost",
      username: "alice",
      password,
    });

    clientRef.current = client;

    client.onStatusChange = (status) => {
      console.log("Status:", status);

      setStatus(status);

      if (status === "disconnected" || status === "error") {
        setJid(null);
      }
    };

    client.onOnline = (jid) => {
      console.log("Online:", jid);

      setJid(jid);

      void discoverServices(client);
    };

    client.onMessage = (message) => {
      console.log("Incoming message:", message);
    };

    client.onPresence = (presence) => {
      console.log("Presence:", presence);
    };

    client.onError = (error) => {
      console.error("XMPP error:", error);
    };

    client.connect();
  }

  async function discoverServices(client: XMPPClient) {
    try {
      const [info, items] = await Promise.all([
        client.discoverInfo("localhost"),
        client.discoverItems("localhost"),
      ]);

      console.log("Server identities:", info.identities);
      console.log("Server features:", info.features);

      console.table({
        messageArchive: info.features.has(NS.MAM),
        messageCarbons: info.features.has(NS.CARBONS),
        ping: info.features.has(NS.PING),
        blocking: info.features.has(NS.BLOCKING),
      });

      console.table(items);

      const services = items.filter((item) => item.node === null);

      const results = await Promise.allSettled(
        services.map(async (service) => {
          const info = await client.discoverInfo(service.jid);

          return {
            jid: service.jid,
            features: info.features,
            identities: info.identities,
          };
        }),
      );

      for (const result of results) {
        if (result.status === "rejected") {
          console.warn(result.reason);
          continue;
        }

        const service = result.value;

        if (service.features.has(NS.UPLOAD)) {
          console.log("Upload service:", service.jid);
        }

        if (service.features.has(NS.MUC)) {
          console.log("MUC service:", service.jid);
        }

        if (service.features.has(NS.PUBSUB)) {
          console.log("PubSub service:", service.jid);
        }
      }
    } catch (error) {
      console.error("Discovery failed:", error);
    }
  }

  function handleSendMessage() {
    const client = clientRef.current;

    if (!client?.isOnline) return;

    const id = client.sendMessage({
      to: "bob@localhost",
      body: "Hello Bob from Next.js!",
    });

    console.log("Sent message:", id);
  }

  function disconnect() {
    clientRef.current?.disconnect();
    clientRef.current = null;
  }

  useEffect(() => {
    return () => {
      clientRef.current?.disconnect();
      clientRef.current = null;
    };
  }, []);

  return (
    <main className="flex flex-col items-center gap-4 p-10">
      <h1 className="text-2xl font-bold">XMPP Playground</h1>

      <p>Status: {status}</p>

      <p>JID: {jid ?? "-"}</p>

      <button
        type="button"
        onClick={connect}
        disabled={status !== "disconnected" && status !== "error"}
        className="cursor-pointer rounded bg-green-600 px-4 py-2 text-white disabled:opacity-50"
      >
        Connect
      </button>

      <button
        type="button"
        onClick={disconnect}
        disabled={status === "disconnected"}
        className="cursor-pointer rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50"
      >
        Disconnect
      </button>

      <button
        type="button"
        onClick={handleSendMessage}
        disabled={status !== "online"}
        className="cursor-pointer rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
      >
        Send message
      </button>
    </main>
  );
}
