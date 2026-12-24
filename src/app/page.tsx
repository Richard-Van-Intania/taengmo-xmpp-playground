"use client";

import { useEffect, useRef, useState } from "react";
import ConnectDialog, {
  type ConnectCredentials,
} from "@/components/ConnectDialog";
import MessageInput from "@/components/MessageInput";
import MessageList, { type UIMessage } from "@/components/MessageList";
import type { ChatState } from "@/xmpp";
import { type ConnectionStatus, NS, XMPPClient } from "@/xmpp";

export default function Home() {
  const clientRef = useRef<XMPPClient | null>(null);

  const [status, setStatus] = useState<ConnectionStatus>("disconnected");

  const [jid, setJid] = useState<string | null>(null);

  const [messages, setMessages] = useState<UIMessage[]>([]);

  const [typingUsers, setTypingUsers] = useState<Set<string>>(new Set());

  const [recipient, setRecipient] = useState("");

  function connect({ username, password, recipient }: ConnectCredentials) {
    clientRef.current?.disconnect();

    setRecipient(recipient);
    setMessages([]);
    setTypingUsers(new Set());

    const client = new XMPPClient({
      url: "wss://localhost:5443/websocket",
      domain: "localhost",
      username,
      password,
    });

    clientRef.current = client;

    client.onStatusChange = (status) => {
      console.log("Status:", status);

      setStatus(status);

      if (status === "disconnected" || status === "error") {
        setJid(null);
        setMessages([]);
        setTypingUsers(new Set());
      }
    };

    client.onOnline = (jid) => {
      console.log("Online:", jid);

      setJid(jid);

      void discoverServices(client);
    };

    client.onMessage = (message) => {
      console.log("Incoming message:", message);

      if (message.type !== "chat" || !message.body || !message.from) {
        return;
      }

      if (message.from?.split("/")[0] !== recipient) {
        return;
      }
      const incoming: UIMessage = {
        id: crypto.randomUUID(),
        from: message.from,
        to: message.to ?? client.jid ?? "",
        body: message.body,
        timestamp: new Date(),
        isMine: false,
      };

      setMessages((previous) => [...previous, incoming]);
    };

    client.onPresence = (presence) => {
      console.log("Presence:", presence);
    };

    client.onError = (error) => {
      console.error("XMPP error:", error);
    };

    client.onChatState = (notification) => {
      if (notification.from.split("/")[0] !== recipient) {
        return;
      }

      console.log("Chat state:", notification);

      const from = notification.from;

      setTypingUsers((previous) => {
        const next = new Set(previous);

        if (notification.state === "composing") {
          next.add(from);
        } else {
          next.delete(from);
        }

        return next;
      });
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

  function handleSendMessage(body: string) {
    const client = clientRef.current;

    if (!client?.isOnline || !client.jid || !recipient) return;

    const id = client.sendMessage({
      to: recipient,
      body,
    });

    const outgoing: UIMessage = {
      id,
      from: client.jid,
      to: recipient,
      body,
      timestamp: new Date(),
      isMine: true,
    };

    setMessages((previous) => [...previous, outgoing]);
  }

  function handleChatState(state: ChatState) {
    if (!recipient) return;

    clientRef.current?.sendChatState(recipient, state);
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

  async function testHistory() {
    const client = clientRef.current;

    if (!client?.isOnline) return;

    try {
      const result = await client.getHistory({
        withJid: recipient,
        max: 20,
      });

      console.log("MAM result:", result);

      console.table(
        result.messages.map((message) => ({
          archiveId: message.archiveId,
          from: message.from,
          to: message.to,
          body: message.body,
          timestamp: message.timestamp,
        })),
      );

      console.log("Total archived entries:", result.count);
      console.log("First cursor:", result.first);
      console.log("Last cursor:", result.last);
      console.log("Complete:", result.complete);
    } catch (error) {
      console.error("MAM query failed:", error);
    }
  }

  return (
    <main className="flex flex-col items-center gap-4 p-10">
      <h1 className="text-2xl font-bold">XMPP Playground</h1>

      <p>Status: {status}</p>

      <p>JID: {jid ?? "-"}</p>

      <p>Recipient: {recipient || "-"}</p>

      <ConnectDialog
        onConnect={connect}
        disabled={status !== "disconnected" && status !== "error"}
      />

      <button
        type="button"
        onClick={disconnect}
        disabled={status === "disconnected"}
        className="cursor-pointer rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50"
      >
        Disconnect
      </button>

      <MessageList messages={messages} />

      <div
        aria-live="polite"
        className="min-h-5 w-full max-w-lg text-sm text-gray-500"
      >
        {Array.from(typingUsers).map((from) => (
          <p key={from}>{from.split("@")[0]} is typing...</p>
        ))}
      </div>

      <MessageInput
        key={jid ?? "offline"}
        onSend={handleSendMessage}
        onChatState={handleChatState}
        disabled={status !== "online"}
      />

      <button
        type="button"
        onClick={testHistory}
        disabled={status !== "online"}
        className="cursor-pointer rounded-lg bg-purple-600 px-4 py-2 text-white disabled:opacity-50"
      >
        Load history
      </button>
    </main>
  );
}
