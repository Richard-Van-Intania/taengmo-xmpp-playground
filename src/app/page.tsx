"use client";

import { useEffect, useRef, useState } from "react";
import {
  authenticatePlain,
  getAuthMechanisms,
  IQManager,
  NS,
  parseMessage,
  parsePresence,
  sendMessage,
  sendPresence,
  sendUnavailablePresence,
} from "@/xmpp";

export default function Page() {
  const socketRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState("Disconnected");

  function openStream(socket: WebSocket) {
    socket.send(
      `<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="localhost" version="1.0"/>`,
    );
  }

  async function bindResource(iq: IQManager): Promise<string> {
    const bind = document.createElementNS(NS.BIND, "bind");

    const response = await iq.request({
      type: "set",
      payload: bind,
    });

    const jid = response.getElementsByTagNameNS(NS.BIND, "jid")[0]?.textContent;

    if (!jid) {
      throw new Error("Resource binding returned no JID");
    }

    return jid;
  }

  function handleSendMessage() {
    const socket = socketRef.current;

    if (!socket || status !== "Online") return;

    const id = sendMessage(socket, {
      to: "bob@localhost",
      body: "Hello Bob from Next.js!",
    });

    console.log("Sent message ID:", id);
  }

  function discoverInfo(socket: WebSocket) {
    socket.send(`<iq xmlns="${NS.CLIENT}" type="get" to="localhost" id="disco-info-1">
    <query xmlns="${NS.DISCO_INFO}"/>
</iq>`);
  }
  function discoverItems(socket: WebSocket) {
    socket.send(`<iq xmlns="${NS.CLIENT}" type="get" to="localhost" id="disco-items-1">
    <query xmlns="${NS.DISCO_ITEMS}"/>
</iq>`);
  }

  function handleDiscoInfo(query: Element) {
    const identities = Array.from(
      query.getElementsByTagNameNS(NS.DISCO_INFO, "identity"),
    ).map((element) => ({
      category: element.getAttribute("category"),
      type: element.getAttribute("type"),
      name: element.getAttribute("name"),
    }));

    const features = new Set(
      Array.from(query.getElementsByTagNameNS(NS.DISCO_INFO, "feature"))
        .map((element) => element.getAttribute("var"))
        .filter((value): value is string => value !== null),
    );

    console.log("Server identities:", identities);
    console.log("Server features:", features);

    console.table({
      messageArchive: features.has(NS.MAM),
      messageCarbons: features.has(NS.CARBONS),
      ping: features.has(NS.PING),
      blocking: features.has(NS.BLOCKING),
    });
  }

  function handleDiscoItems(query: Element) {
    const items = Array.from(
      query.getElementsByTagNameNS(NS.DISCO_ITEMS, "item"),
    ).map((element) => ({
      jid: element.getAttribute("jid"),
      name: element.getAttribute("name"),
      node: element.getAttribute("node"),
    }));

    console.table(items);
  }

  function connect() {
    if (socketRef.current) return;

    setStatus("Connecting");

    const socket = new WebSocket("wss://localhost:5443/websocket", "xmpp");

    socketRef.current = socket;

    const iq = new IQManager(socket, "localhost");

    socket.onopen = () => {
      console.log("WebSocket connected");
      console.log("Protocol:", socket.protocol);

      setStatus("Connected");

      openStream(socket);
    };

    socket.onmessage = async (event) => {
      console.log("Received:", event.data);

      const parser = new DOMParser();

      const document = parser.parseFromString(event.data, "application/xml");

      const root = document.documentElement;

      if (iq.handleResponse(root)) {
        return;
      }

      switch (root.localName) {
        case "open":
          console.log("Stream opened");
          break;

        case "features": {
          const mechanisms = getAuthMechanisms(root);

          if (mechanisms.includes("PLAIN")) {
            setStatus("Authenticating");

            const password = window.prompt("Alice's password");

            if (password !== null) {
              authenticatePlain(socket, "alice", password);
            }

            break;
          }

          const bind = root.getElementsByTagNameNS(NS.BIND, "bind");

          if (bind.length > 0) {
            try {
              setStatus("Binding resource");

              const jid = await bindResource(iq);

              console.log("Resource bound:", jid);

              sendPresence(socket);

              discoverInfo(socket);
              discoverItems(socket);

              setStatus("Online");
            } catch (error) {
              console.error("Binding failed:", error);

              if (socket.readyState === WebSocket.OPEN) {
                setStatus("Binding failed");
              }
            }
          }

          break;
        }

        case "success": {
          if (root.namespaceURI !== NS.SASL) break;

          console.log("Authentication successful");

          setStatus("Authenticated");
          openStream(socket);

          break;
        }

        case "failure": {
          if (root.namespaceURI !== NS.SASL) break;

          console.error("Authentication failed");

          setStatus("Authentication failed");

          break;
        }

        case "iq": {
          const id = root.getAttribute("id");
          const type = root.getAttribute("type");

          if (type === "error") {
            console.error("IQ error:", id, event.data);
            break;
          }

          if (type !== "result") break;

          switch (id) {
            case "disco-info-1": {
              const query = root.getElementsByTagNameNS(
                NS.DISCO_INFO,
                "query",
              )[0];

              if (query) {
                handleDiscoInfo(query);
              }

              break;
            }

            case "disco-items-1": {
              const query = root.getElementsByTagNameNS(
                NS.DISCO_ITEMS,
                "query",
              )[0];

              if (query) {
                handleDiscoItems(query);
              }

              break;
            }
          }

          break;
        }

        case "presence": {
          const presence = parsePresence(root);

          console.log("Presence:", presence);

          break;
        }

        case "message": {
          const message = parseMessage(root);

          console.log("Incoming message:", message);

          break;
        }
      }
    };

    socket.onerror = (event) => {
      console.log("WebSocket error", {
        type: event.type,
        url: socket.url,
        readyState: socket.readyState,
      });
    };

    socket.onclose = (event) => {
      console.log("WebSocket closed:", {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
      });

      iq.clear();

      socketRef.current = null;

      setStatus("Disconnected");
    };
  }

  function disconnect() {
    const socket = socketRef.current;

    if (!socket) return;

    if (status === "Online") {
      sendUnavailablePresence(socket);
    }

    socket.close(1000, "User disconnected");
  }

  useEffect(() => {
    return () => {
      socketRef.current?.close();
    };
  }, []);

  return (
    <main className="flex flex-col items-center gap-4 p-10">
      <p>Status: {status}</p>

      <button
        type="button"
        onClick={connect}
        className="rounded bg-green-600 px-4 py-2 text-white"
      >
        Connect
      </button>

      <button
        type="button"
        disabled={status !== "Online"}
        onClick={handleSendMessage}
        className="cursor-pointer rounded bg-blue-600 px-4 py-2 text-white"
      >
        Send message
      </button>

      <button
        type="button"
        onClick={disconnect}
        className="rounded bg-red-600 px-4 py-2 text-white"
      >
        Disconnect
      </button>
    </main>
  );
}

// d6f318c6bea3237ce95ec81fbbbe2146f697c30cc03effbeefb923fa7f068bfe
