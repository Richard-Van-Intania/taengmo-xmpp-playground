"use client";

import { useEffect, useRef, useState } from "react";

const NS = {
  CLIENT: "jabber:client",
  DISCO_INFO: "http://jabber.org/protocol/disco#info",
  DISCO_ITEMS: "http://jabber.org/protocol/disco#items",
  MAM: "urn:xmpp:mam:2",
  CARBONS: "urn:xmpp:carbons:2",
  UPLOAD: "urn:xmpp:http:upload:0",
  PING: "urn:xmpp:ping",
  BLOCKING: "urn:xmpp:blocking",
  MUC: "http://jabber.org/protocol/muc",
} as const;

export default function Page() {
  const socketRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState("Disconnected");

  function authenticate(socket: WebSocket, username: string, password: string) {
    if (!socket.url.startsWith("wss://")) {
      throw new Error("Authentication requires WSS");
    }

    const credentials = `\0${username}\0${password}`;

    const bytes = new TextEncoder().encode(credentials);
    const encoded = btoa(String.fromCharCode(...bytes));

    socket.send(
      `<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${encoded}</auth>`,
    );
  }

  function openStream(socket: WebSocket) {
    socket.send(
      `<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="localhost" version="1.0"/>`,
    );
  }

  function bindResource(socket: WebSocket) {
    socket.send(`<iq xmlns="jabber:client" type="set" id="bind-1">
    <bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"/>
</iq>`);
  }

  function sendPresence(socket: WebSocket) {
    socket.send(`<presence xmlns="jabber:client"/>`);
  }

  function sendMessage(to: string, body: string) {
    const socket = socketRef.current;

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const ns = "jabber:client";

    const message = document.createElementNS(ns, "message");

    message.setAttribute("to", to);
    message.setAttribute("type", "chat");
    message.setAttribute("id", crypto.randomUUID());

    const content = document.createElementNS(ns, "body");
    content.textContent = body;

    message.appendChild(content);

    const xml = new XMLSerializer().serializeToString(message);

    console.log("Sending:", xml);

    socket.send(xml);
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

    socket.onopen = () => {
      console.log("WebSocket connected");
      console.log("Protocol:", socket.protocol);

      setStatus("Connected");

      openStream(socket);
    };

    socket.onmessage = (event) => {
      console.log("Received:", event.data);

      const parser = new DOMParser();
      const document = parser.parseFromString(event.data, "application/xml");

      const root = document.documentElement;

      const sasl = "urn:ietf:params:xml:ns:xmpp-sasl";

      switch (root.localName) {
        case "open":
          console.log("Stream opened");
          break;

        case "features": {
          const mechanisms = Array.from(
            root.getElementsByTagNameNS(sasl, "mechanism"),
          ).map((element) => element.textContent);

          if (mechanisms.includes("PLAIN")) {
            setStatus("Authenticating");

            const password = window.prompt("Alice's password");

            if (password !== null) {
              authenticate(socket, "alice", password);
            }

            break;
          }

          const bind = root.getElementsByTagNameNS(
            "urn:ietf:params:xml:ns:xmpp-bind",
            "bind",
          );

          if (bind.length > 0) {
            setStatus("Binding resource");
            bindResource(socket);
          }

          break;
        }

        case "success":
          if (root.namespaceURI !== sasl) break;

          console.log("Authentication successful");

          setStatus("Authenticated");

          openStream(socket);
          break;

        case "failure":
          if (root.namespaceURI !== sasl) break;

          console.error("Authentication failed");

          setStatus("Authentication failed");
          break;

        case "iq": {
          const id = root.getAttribute("id");
          const type = root.getAttribute("type");

          if (type === "error") {
            console.error("IQ error:", id, event.data);

            if (id === "bind-1") {
              setStatus("Binding failed");
            }

            break;
          }

          if (type !== "result") break;

          switch (id) {
            case "bind-1": {
              const jid = root.getElementsByTagNameNS(
                "urn:ietf:params:xml:ns:xmpp-bind",
                "jid",
              )[0]?.textContent;

              if (jid) {
                console.log("Resource bound:", jid);

                sendPresence(socket);

                discoverInfo(socket);
                discoverItems(socket);

                setStatus("Online");
              }

              break;
            }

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
          const from = root.getAttribute("from");

          const type = root.getAttribute("type") ?? "available";

          const show = root.getElementsByTagName("show")[0]?.textContent;

          const status = root.getElementsByTagName("status")[0]?.textContent;

          const priority =
            root.getElementsByTagName("priority")[0]?.textContent;

          console.log("Presence:", {
            from,
            type,
            show,
            status,
            priority,
          });

          break;
        }

        case "message": {
          const from = root.getAttribute("from");
          const to = root.getAttribute("to");
          const id = root.getAttribute("id");
          const type = root.getAttribute("type");

          const body = Array.from(root.children).find(
            (element) =>
              element.localName === "body" &&
              element.namespaceURI === "jabber:client",
          )?.textContent;

          if (type === "chat" && body) {
            console.log("Incoming message:", {
              id,
              from,
              to,
              type,
              body,
            });
          }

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
      console.log("WebSocket closed", {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
      });

      socketRef.current = null;
      setStatus("Disconnected");
    };
  }

  function disconnect() {
    socketRef.current?.close(1000, "User disconnected");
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
        onClick={() => sendMessage("bob@localhost", "Hello Bob from Next.js!")}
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
