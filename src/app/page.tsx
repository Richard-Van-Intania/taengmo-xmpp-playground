"use client";

import { useEffect, useRef, useState } from "react";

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

          if (id === "bind-1" && type === "result") {
            const jid = root.getElementsByTagNameNS(
              "urn:ietf:params:xml:ns:xmpp-bind",
              "jid",
            )[0]?.textContent;

            if (jid) {
              console.log("Resource bound:", jid);

              sendPresence(socket);

              setStatus("Online");
            }
          }

          if (id === "bind-1" && type === "error") {
            console.error("Resource binding failed:", event.data);
            setStatus("Binding failed");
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
